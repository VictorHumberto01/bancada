"""Lê a bateria de fones da Apple e da Beats, que não usam o serviço padrão do Bluetooth.

Uso: apple_battery.py ENDEREÇO. Imprime uma lista JSON e não muda nada no fone.
"""
import json
import socket
import sys
import time

CHANNEL = 0x1001
HELLO = bytes.fromhex("00000400010002000000000000000000")
SUBSCRIBE = bytes.fromhex("040004000f00ffffffff")
BATTERY = bytes.fromhex("040004000400")
PARTS = {1: "single", 2: "right", 4: "left", 8: "case"}
CHARGING, DISCONNECTED = (1, 5), 4
LIMIT = 6


def read(address):
    end = time.monotonic() + LIMIT
    kind = socket.SOCK_SEQPACKET
    with socket.socket(socket.AF_BLUETOOTH, kind, socket.BTPROTO_L2CAP) as link:
        link.settimeout(LIMIT)
        link.connect((address, CHANNEL))
        link.send(HELLO)
        asked = False
        while time.monotonic() < end:
            packet = link.recv(1024)
            if not asked:
                link.send(SUBSCRIBE)
                asked = True
            if packet.startswith(BATTERY) and len(packet) > 6:
                return parse(packet)
    return []


def parse(packet):
    found = []
    for i in range(packet[6]):
        block = packet[7 + 5 * i:12 + 5 * i]
        if len(block) < 5 or block[0] not in PARTS or block[3] == DISCONNECTED or block[2] > 100:
            continue
        found.append({"part": PARTS[block[0]], "percent": block[2], "charging": block[3] in CHARGING})
    return found


if __name__ == "__main__":
    try:
        print(json.dumps(read(sys.argv[1])))
    except OSError as error:
        sys.exit(str(error))
