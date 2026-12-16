"""QLoRA-finjustering av Chill AI:s modell på insamlad träningsdata.

Exempel:
    python training\\train-qlora.py
    python training\\train-qlora.py --dataset %USERPROFILE%\\.chill\\training\\dataset.jsonl --epochs 3

Krav: NVIDIA-GPU (RTX 2080 Ti 11 GB räcker för 7B i 4-bit), Python 3.10-3.13,
      pip install -r training\\requirements.txt
Basmodellen laddas ner automatiskt från Hugging Face första gången (~15 GB).
"""
import argparse
import json
import os
import sys
from dataclasses import dataclass
from typing import Any

import torch
from datasets import load_dataset
from peft import LoraConfig, PeftModel, get_peft_model, prepare_model_for_kbit_training
from transformers import (
    AutoModelForCausalLM,
    AutoTokenizer,
    BitsAndBytesConfig,
    Trainer,
    TrainingArguments,
)


def parse_args() -> argparse.Namespace:
    home = os.path.expanduser("~")
    p = argparse.ArgumentParser(description="QLoRA-finetuning för Chill AI")
    p.add_argument("--dataset", default=os.path.join(home, ".chill", "training", "dataset.jsonl"))
    p.add_argument("--base", default="Qwen/Qwen2.5-Coder-7B-Instruct")
    p.add_argument("--out", default=os.path.join(home, ".chill", "training", "lora-out"))
    p.add_argument("--epochs", type=float, default=3)
    p.add_argument("--lr", type=float, default=2e-4)
    p.add_argument("--max-len", type=int, default=4096)
    p.add_argument("--force", action="store_true", help="kör även med mycket lite data (överanpassar)")
    p.add_argument("--merge", action="store_true", help="slå ihop adaptern med basmodellen efter träning")
    return p.parse_args()


def encode_example(tok: Any, messages: list, max_len: int) -> dict:
    """Tokeniserar en konversation och maskerar allt utom assistentens svar (-100)."""
    full_text = tok.apply_chat_template(messages, tokenize=False)
    ids = tok(full_text, add_special_tokens=False)["input_ids"]
    labels = [-100] * len(ids)

    for i, m in enumerate(messages):
        if m.get("role") != "assistant":
            continue
        try:
            prefix_ids = tok(
                tok.apply_chat_template(messages[:i], tokenize=False, add_generation_prompt=True),
                add_special_tokens=False,
            )["input_ids"]
            upto_ids = tok(
                tok.apply_chat_template(messages[: i + 1], tokenize=False),
                add_special_tokens=False,
            )["input_ids"]
            common = 0
            n = min(len(prefix_ids), len(upto_ids), len(ids))
            while common < n and prefix_ids[common] == ids[common]:
                common += 1
            end = min(len(upto_ids), len(ids))
            if end > common:
                labels[common:end] = ids[common:end]
        except Exception:
            # Om mallen inte går att dela upp: träna på hela svaret i stället.
            labels = list(ids)

    if len(ids) > max_len:
        ids = ids[-max_len:]
        labels = labels[-max_len:]
    return {"input_ids": ids, "labels": labels}


@dataclass
class PadCollator:
    pad_token_id: int

    def __call__(self, features: list) -> dict:
        maxlen = max(len(f["input_ids"]) for f in features)
        batch = {"input_ids": [], "attention_mask": [], "labels": []}
        for f in features:
            pad = maxlen - len(f["input_ids"])
            batch["input_ids"].append(f["input_ids"] + [self.pad_token_id] * pad)
            batch["attention_mask"].append([1] * len(f["input_ids"]) + [0] * pad)
            batch["labels"].append(f["labels"] + [-100] * pad)
        return {k: torch.tensor(v, dtype=torch.long) for k, v in batch.items()}


def main() -> int:
    args = parse_args()
    if not torch.cuda.is_available():
        print("Ingen CUDA-GPU hittades – finjustering på CPU är inte praktiskt.", file=sys.stderr)
        return 1
    if not os.path.exists(args.dataset):
        print(f"Dataset saknas: {args.dataset}\nKör först: chill training", file=sys.stderr)
        return 1

    rows = []
    with open(args.dataset, encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line:
                rows.append(json.loads(line))
    if len(rows) < 10 and not args.force:
        print(f"Bara {len(rows)} exempel i datasetet – för lite för meningsfull träning.", file=sys.stderr)
        print("Samla fler körningar med chill, eller kör med --force för ett rent tekniktest.", file=sys.stderr)
        return 1

    print(f"Basmodell:  {args.base}")
    print(f"Dataset:    {len(rows)} exempel från {args.dataset}")
    print(f"Utdata:     {args.out}")

    tok = AutoTokenizer.from_pretrained(args.base)
    if tok.pad_token is None:
        tok.pad_token = tok.eos_token

    bnb = BitsAndBytesConfig(
        load_in_4bit=True,
        bnb_4bit_quant_type="nf4",
        bnb_4bit_compute_dtype=torch.float16,
        bnb_4bit_use_double_quant=True,
    )
    model = AutoModelForCausalLM.from_pretrained(args.base, quantization_config=bnb, device_map="auto")
    model = prepare_model_for_kbit_training(model)
    model.config.use_cache = False

    lora = LoraConfig(
        r=16,
        lora_alpha=32,
        lora_dropout=0.05,
        bias="none",
        task_type="CAUSAL_LM",
        target_modules=["q_proj", "k_proj", "v_proj", "o_proj", "gate_proj", "up_proj", "down_proj"],
    )
    model = get_peft_model(model, lora)
    model.print_trainable_parameters()

    ds = load_dataset("json", data_files=args.dataset, split="train")
    ds = ds.map(lambda r: encode_example(tok, r["messages"], args.max_len), remove_columns=ds.column_names)

    training_args = TrainingArguments(
        output_dir=args.out,
        per_device_train_batch_size=1,
        gradient_accumulation_steps=8,
        num_train_epochs=args.epochs,
        learning_rate=args.lr,
        fp16=True,
        logging_steps=1,
        save_strategy="epoch",
        gradient_checkpointing=True,
        optim="paged_adamw_8bit",
        max_grad_norm=0.3,
        warmup_ratio=0.03,
        lr_scheduler_type="cosine",
        report_to="none",
        dataloader_pin_memory=False,
    )

    trainer = Trainer(
        model=model,
        args=training_args,
        train_dataset=ds,
        data_collator=PadCollator(tok.pad_token_id),
    )
    trainer.train()
    trainer.save_model(args.out)
    tok.save_pretrained(args.out)
    print(f"\nKlart! LoRA-adaptern ligger i {args.out}")

    if args.merge:
        merged_dir = args.out.rstrip("\\/") + "-merged"
        print(f"Slår ihop adaptern med basmodellen → {merged_dir}")
        del trainer, model
        torch.cuda.empty_cache()
        base_model = AutoModelForCausalLM.from_pretrained(args.base, torch_dtype=torch.float16, device_map="cpu")
        merged = PeftModel.from_pretrained(base_model, args.out).merge_and_unload()
        merged.save_pretrained(merged_dir)
        tok.save_pretrained(merged_dir)
        print(f"Färdig mergad modell: {merged_dir}")
    print("Nästa steg: se training\\README.md för hur du importerar modellen till Ollama.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
