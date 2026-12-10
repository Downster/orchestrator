async function openBehind(url) {
  const browserWindow = await chrome.windows.getLastFocused({ windowTypes: ["normal"] }).catch(() => undefined);
  if (browserWindow?.type === "normal") return chrome.tabs.create({ windowId: browserWindow.id, url, active: false });
  return chrome.windows.create({ url, focused: false });
}

chrome.runtime.onMessage.addListener((message) => {
  if (message?.type === "open-behind" && typeof message.url === "string" && message.url.startsWith("https://")) openBehind(message.url);
});
