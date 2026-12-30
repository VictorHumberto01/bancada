# Bancada

Extensão para o GNOME Shell 51: ícones na área de trabalho com pilhas, no estilo do macOS, e 25 widgets que podem ser arrastados e redimensionados, tudo com o visual da libadwaita. Importa posições e configurações do Desktop Icons NG e de extensões parecidas. Segue o idioma do sistema: português, espanhol e, nos demais, inglês.

![Bancada](docs/bancada.png)

- **Pilhas** por tipo ou data, ou ícones livres; vários monitores; prévia com a barra de espaço.
- **Widgets:** relógios, calendário, clima, tarefas, notas, hábitos, flashcards, Anki, pomodoro, música, fotos, pastas, sistema, rede, baterias e outros.
- **Anki:** estuda os baralhos do Anki instalado e grava as revisões nele.
- **Baterias:** inclui aparelhos Bluetooth, até fones da Apple e da Beats.

## Instalação

Precisa do GNOME Shell 51 no Wayland. No Fedora:

```bash
sudo dnf install gjs gtk4 libadwaita upower gnome-autoar libgweather gnome-desktop4 sushi python3
```

```bash
ferramentas/instalar.sh
```

Saia da sessão, entre de novo e ative:

```bash
gnome-extensions enable bancada@victorhumberto01.github.io
```

Sem o `sushi` não há prévia, sem o `gnome-autoar` não há menu de compactar e sem o `libgweather` não há clima; o resto funciona.

## Licença

[GPL-2.0-or-later](LICENSE).
