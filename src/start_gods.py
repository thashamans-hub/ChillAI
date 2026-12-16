import subprocess
import os

def start_emulator():
    rom_path = "C:\ChillAI\GODS\GODS.rom"
    config_path = "C:\ChillAI\GODS\config.uae"
    if not os.path.exists(rom_path):
        print("GODS ROM-filen saknas. Se till att den är placerad i C:\ChillAI\GODS\")
        return
    if not os.path.exists(config_path):
        print("Konfigurationsfilen saknas. Se till att den är placerad i C:\ChillAI\GODS\")
        return
    command = ["C:\Program Files\WinUAE\WinUAE.exe", "-config", config_path]
    subprocess.run(command)

if __name__ == "__main__":
    start_emulator()
