export const root = document.createElement('main');
root.id = 'beforehi';
root.className = 'shell';
root.innerHTML = `
  <div class="mini-screen"></div>
  <div class="dock-glow" aria-hidden="true" hidden></div>
  <nav class="tab-dock" aria-label="BeforeHi" hidden></nav>
  <div class="mini-feedback">
    <p class="feedback-status" role="status"></p>
    <p class="feedback-error" role="alert"></p>
  </div>
  <div id="list-actions-menu" class="list-actions-menu" role="group" aria-label="Row actions" hidden></div>
  <button class="button quote-action" type="button" aria-label="Ask about selected text" hidden>Ask</button>
  <dialog class="bottom-sheet" aria-labelledby="bottom-sheet-title"></dialog>`;
document.body.append(root);
