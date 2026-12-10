document.addEventListener(
  "click",
  (event) => {
    const link = event.target.closest?.('a[target="_blank"]');
    const isPlainClick = event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey;
    if (!link || !isPlainClick) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    chrome.runtime.sendMessage({ type: "open-behind", url: link.href });
  },
  true,
);
