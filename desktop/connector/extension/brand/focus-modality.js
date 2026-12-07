/*
 * Keyboard-only focus modality. A focus ring is drawn only while a person navigates by keyboard.
 * Tab and the arrow keys mark the page as keyboard; a pointer, a touch or the window losing focus
 * marks it as pointer, so a click or tap never paints a ring. Every focus style in these pages is
 * scoped under html[data-focus-modality="keyboard"].
 */
(function () {
  var root = document.documentElement;
  function useKeyboard() { root.setAttribute("data-focus-modality", "keyboard"); }
  function usePointer() { root.setAttribute("data-focus-modality", "pointer"); }
  usePointer();
  document.addEventListener("keydown", function (event) {
    if (event.key === "Tab") { useKeyboard(); return; }
    if (event.key === "ArrowUp" || event.key === "ArrowDown" || event.key === "ArrowLeft" || event.key === "ArrowRight") {
      var target = event.target;
      var typing = target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT" || target.isContentEditable === true);
      if (!typing) useKeyboard();
    }
  }, true);
  document.addEventListener("pointerdown", usePointer, true);
  document.addEventListener("touchstart", usePointer, { capture: true, passive: true });
  window.addEventListener("blur", usePointer);
})();
