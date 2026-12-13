(() => {
  "use strict";

  const accountsKey = "thugan-games.accounts.v1";
  const sessionKey = "thugan-games.session.v1";
  const chumovoySessionKey = "chumovoy-session";
  const chumovoySaveKey = "chumovoy-adaptive";
  const chumovoyUrl = "https://thugan.github.io/chumovoy-simulator/";
  const skins = Array.isArray(window.THUGAN_CHUMOVOY_SKINS) ? window.THUGAN_CHUMOVOY_SKINS : [];
  const dialog = document.getElementById("profileDialog");
  const openButton = document.getElementById("openProfileButton");
  const closeButton = document.getElementById("closeProfileButton");
  const refreshButton = document.getElementById("refreshChumovoySkins");
  const skinGrid = document.getElementById("skinGrid");
  const skinStatus = document.getElementById("skinStatus");
  const skinCount = document.getElementById("skinCount");
  const accountStatus = document.getElementById("chumovoyAccountStatus");
  const avatar = document.getElementById("avatar");

  function readJson(key, fallback) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null");
      return value && typeof value === "object" ? value : fallback;
    } catch {
      return fallback;
    }
  }

  function currentProfile() {
    const username = sessionStorage.getItem(sessionKey);
    if (!username) return null;
    const accounts = readJson(accountsKey, {});
    const key = username.normalize("NFKC").toLocaleLowerCase();
    return accounts[key] ? { key, accounts, account: accounts[key], username } : null;
  }

  function saveProfile(profile, changes) {
    if (!profile || !profile.account) return false;
    const next = { ...profile.account, ...changes };
    profile.accounts[profile.key] = next;
    try {
      localStorage.setItem(accountsKey, JSON.stringify(profile.accounts));
      profile.account = next;
      return true;
    } catch {
      return false;
    }
  }

  function setStatus(message, state = "") {
    skinStatus.textContent = message;
    skinStatus.dataset.state = state;
  }

  function updateAvatar() {
    const profile = currentProfile();
    const skin = profile && skins.find(item => item.id === Number(profile.account.chumovoySkinId));
    avatar.replaceChildren();
    if (skin) {
      avatar.style.background = skin.accent;
      const image = document.createElement("img");
      image.src = skin.image;
      image.alt = "";
      avatar.append(image);
      avatar.title = "Аватар: " + skin.name;
    } else {
      avatar.style.background = "var(--lime)";
      avatar.textContent = Array.from(profile?.username || "T")[0] || "T";
      avatar.title = "Обрати аватар із Чумовой X";
    }
  }

  function sourceAccount() {
    if (location.origin !== new URL(chumovoyUrl).origin) {
      return { error: "Щоб підтягнути прогрес, відкрий Thugan Games і Чумовой X на thugan.github.io в тому самому браузері." };
    }
    const session = readJson(chumovoySessionKey, null);
    const userId = String(session?.user?.id || "");
    if (!userId) return { error: "Спочатку відкрий Чумовой X і увійди або зареєструйся в акаунті." };
    const save = readJson(chumovoySaveKey, null);
    if (!save) return { userId, userName: session.user?.user_metadata?.nickname || "", world: 0, hasSave: false };
    const savedWorld = Number(save.world);
    const rebirth = Number(save.r);
    const world = Number.isInteger(savedWorld)
      ? Math.max(0, Math.min(skins.length - 1, savedWorld))
      : Math.max(0, Math.min(skins.length - 1, Number.isFinite(rebirth) ? Math.floor(rebirth / 10) : 0));
    return { userId, userName: session.user?.user_metadata?.nickname || "", world, hasSave: true };
  }

  function renderSkins(source) {
    const profile = currentProfile();
    skinGrid.replaceChildren();
    const connectedId = String(profile?.account.chumovoyUserId || "");
    if (!source || source.error || !source.userId || connectedId !== source.userId) {
      skinCount.textContent = "акаунт не підключено";
      setStatus(source?.error || "Натисни «Оновити скіни», щоб підключити Чумовой акаунт.", source?.error ? "error" : "");
      return;
    }

    const selectedId = Number(profile.account.chumovoySkinId);
    const availableCount = source.world + 1;
    skinCount.textContent = source.hasSave
      ? availableCount + " із " + skins.length + " відкрито"
      : "доступний стартовий герой";

    skins.forEach(skin => {
      const unlocked = skin.id <= source.world;
      const selected = skin.id === selectedId;
      const card = document.createElement("article");
      card.className = "skin-card" + (unlocked ? "" : " is-locked") + (selected ? " is-selected" : "");
      const image = document.createElement("img");
      image.src = skin.image;
      image.alt = skin.name;
      image.loading = "lazy";
      const name = document.createElement("strong");
      name.textContent = skin.name;
      const button = document.createElement("button");
      button.className = "ui-button " + (selected ? "secondary" : "primary");
      button.type = "button";
      button.textContent = selected ? "Обрано" : unlocked ? "Обрати" : "Закрито";
      button.disabled = !unlocked || selected;
      if (unlocked && !selected) {
        button.addEventListener("click", () => {
          const current = currentProfile();
          const latestSource = sourceAccount();
          if (!current || latestSource.error || latestSource.userId !== String(current.account.chumovoyUserId) || skin.id > latestSource.world) {
            setStatus("Список скінів змінився. Натисни «Оновити скіни».", "error");
            return;
          }
          if (!saveProfile(current, { chumovoySkinId: skin.id })) {
            setStatus("Не вдалося зберегти аватар у цьому браузері.", "error");
            return;
          }
          updateAvatar();
          renderSkins(latestSource);
          setStatus("Аватар змінено на «" + skin.name + "».", "success");
        });
      }
      card.append(image, name, button);
      skinGrid.append(card);
    });

    if (!source.hasSave) {
      setStatus("Підключено" + (source.userName ? " · " + source.userName : "") + ". Зайди в гру Чумовой X і повернись сюди, щоб оновити прогрес.", "");
    } else {
      setStatus("Підключено до Чумовой акаунта" + (source.userName ? " · " + source.userName : "") + ". Скіни читаються з прогресу цього браузера.", "success");
    }
  }

  function refreshSkins() {
    const source = sourceAccount();
    const profile = currentProfile();
    if (source.error) {
      renderSkins(source);
      document.getElementById("chumovoyAccountLink").href = chumovoyUrl;
      return;
    }
    if (!profile) {
      setStatus("Спочатку увійди до Thugan Games.", "error");
      return;
    }
    if (!saveProfile(profile, { chumovoyUserId: source.userId })) {
      setStatus("Не вдалося зберегти підключення в цьому браузері.", "error");
      return;
    }
    const updated = currentProfile();
    renderSkins(source);
    updateAvatar();
    if (!source.hasSave) setStatus("Чумовой акаунт підключено. Спершу відкрий гру в Чумовой X, а потім онови скіни.", "");
    else setStatus("Чумовой акаунт підключено — доступно " + (source.world + 1) + " скін(ів).", "success");
    if (updated) document.getElementById("chumovoyAccountStatus").textContent = source.userName
      ? "Підключено: " + source.userName
      : "Чумовой акаунт підключено.";
  }

  function openProfile() {
    updateAvatar();
    if (dialog && !dialog.open) dialog.showModal();
    const source = sourceAccount();
    const profile = currentProfile();
    if (profile && source.userId && String(profile.account.chumovoyUserId) === source.userId) {
      renderSkins(source);
      accountStatus.textContent = source.userName ? "Підключено: " + source.userName : "Акаунт підключено.";
    } else {
      renderSkins(source);
      accountStatus.textContent = "Відкрий Чумовой X у цьому браузері та увійди або зареєструйся.";
    }
  }

  openButton.addEventListener("click", openProfile);
  window.addEventListener("thugan-auth-changed", updateAvatar);
  closeButton.addEventListener("click", () => dialog.close());
  refreshButton.addEventListener("click", refreshSkins);
  dialog.addEventListener("click", event => {
    if (event.target === dialog) dialog.close();
  });
  updateAvatar();
})();
