const statusNode = document.querySelector("#popup-status");
const menuButtons = Array.from(document.querySelectorAll("[data-popup-action]"));

for (const button of menuButtons) {
  button.addEventListener("click", () => {
    void handleMenuAction(button.dataset.popupAction);
  });
}

async function handleMenuAction(action) {
  setBusy(true);
  clearStatus();
  try {
    if (action === "history") {
      await chrome.tabs.create({ url: chrome.runtime.getURL("history.html") });
    } else if (action === "settings") {
      await chrome.runtime.openOptionsPage();
    } else {
      throw new Error("Unknown menu action.");
    }
    window.close();
  } catch (error) {
    setBusy(false);
    statusNode.textContent = error instanceof Error ? error.message : "Unable to open this page.";
    statusNode.hidden = false;
  }
}

function setBusy(busy) {
  for (const button of menuButtons) {
    button.disabled = busy;
  }
}

function clearStatus() {
  statusNode.textContent = "";
  statusNode.hidden = true;
}
