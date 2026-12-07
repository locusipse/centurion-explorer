declare const AsciinemaPlayer: typeof import("asciinema-player");
const output = document.getElementById("terminal-output");
const viewport = document.getElementById("terminal-player");
if (output && viewport) {
  AsciinemaPlayer.create({ data: output.textContent ?? "" }, viewport, {
    preload: true,
    controls: true,
    fit: "width",
    terminalFontSize: "medium",
  });
}
