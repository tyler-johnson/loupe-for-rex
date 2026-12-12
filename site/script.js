(() => {
  "use strict";

  /* ========================================================================
     1. OS Detection (Windows vs macOS)
     ======================================================================== */
  function detectDesktopOS() {
    const platform =
      (navigator.userAgentData && navigator.userAgentData.platform) ||
      navigator.platform ||
      navigator.userAgent ||
      "";
    const lower = platform.toLowerCase();
    if (lower.includes("mac")) return "macos";
    if (lower.includes("win")) return "windows";
    return "windows";
  }

  const detectedOS = detectDesktopOS();
  const downloadBtns = document.querySelectorAll("[data-os-cta]");
  downloadBtns.forEach((btn) => {
    const target = btn.getAttribute("data-os-cta");
    if (target === detectedOS) {
      btn.classList.add("is-primary-os");
    } else {
      btn.classList.remove("is-primary-os");
    }
  });

  /* ========================================================================
     2. Hero Windows / macOS Switcher
     ======================================================================== */
  const heroTabs = document.querySelectorAll("[data-hero-os]");
  const heroSlots = document.querySelectorAll(".hero-slot");
  const heroFrame = document.getElementById("hero-frame");

  function setHeroOS(os) {
    heroTabs.forEach((tab) => {
      const isMatch = tab.getAttribute("data-hero-os") === os;
      tab.classList.toggle("active", isMatch);
      tab.setAttribute("aria-selected", String(isMatch));
    });

    heroSlots.forEach((slot) => {
      const isMatch = slot.getAttribute("data-slot-os") === os;
      slot.classList.toggle("active", isMatch);
    });

    if (heroFrame) {
      heroFrame.setAttribute("data-os", os);
    }

    const osKbds = document.querySelectorAll("kbd[data-kbd-win][data-kbd-mac]");
    osKbds.forEach((kbd) => {
      const label = os === "macos"
        ? kbd.getAttribute("data-kbd-mac")
        : kbd.getAttribute("data-kbd-win");
      if (label) kbd.textContent = label;
    });
  }

  heroTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const os = tab.getAttribute("data-hero-os");
      if (os) setHeroOS(os);
    });
  });

  // Default hero switcher to the visitor's OS (Windows or macOS)
  setHeroOS(detectedOS);

  /* ========================================================================
     3. Screenshot Auto-Detection & Lightbox
     ======================================================================== */
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightbox-img");
  const lightboxCaption = document.getElementById("lightbox-caption");
  const lightboxClose = document.getElementById("lightbox-close");

  function openLightbox(src, alt) {
    if (!lightbox || !lightboxImg) return;
    lightboxImg.src = src;
    lightboxImg.alt = alt || "";
    if (lightboxCaption) lightboxCaption.textContent = alt || "";
    lightbox.hidden = false;
    document.body.style.overflow = "hidden";
  }

  function closeLightbox() {
    if (!lightbox) return;
    lightbox.hidden = true;
    document.body.style.overflow = "";
  }

  if (lightboxClose) {
    lightboxClose.addEventListener("click", closeLightbox);
  }
  if (lightbox) {
    lightbox.addEventListener("click", (e) => {
      if (e.target === lightbox) closeLightbox();
    });
  }
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && lightbox && !lightbox.hidden) {
      closeLightbox();
    }
  });

  document.querySelectorAll(".screenshot-slot").forEach((slot) => {
    const img = slot.querySelector(".screenshot-img");
    if (!img) return;

    const markLoaded = () => {
      if (img.naturalWidth > 0) {
        slot.setAttribute("data-state", "loaded");
      } else {
        slot.setAttribute("data-state", "missing");
      }
    };

    const markMissing = () => {
      slot.setAttribute("data-state", "missing");
    };

    img.addEventListener("load", markLoaded);
    img.addEventListener("error", markMissing);

    if (img.complete) {
      if (img.naturalWidth > 0) {
        markLoaded();
      } else {
        markMissing();
      }
    }

    img.addEventListener("click", () => {
      if (slot.getAttribute("data-state") === "loaded") {
        openLightbox(img.src, img.alt);
      }
    });
  });

  /* ========================================================================
     4. Mouse-Tracking Spotlight Glow on Cards
     ======================================================================== */
  document.querySelectorAll(".spotlight-card").forEach((card) => {
    card.addEventListener("pointermove", (e) => {
      const rect = card.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      card.style.setProperty("--mx", `${x}px`);
      card.style.setProperty("--my", `${y}px`);
    });
  });

  /* ========================================================================
     5. Live Interactive Theme Switcher (9 Built-in Loupe Themes)
     ======================================================================== */
  const THEME_LABELS = {
    dark: "Obsidian Dark",
    light: "Daylight Light",
    "catppuccin-mocha": "Catppuccin Mocha",
    "tokyo-night": "Tokyo Night",
    nord: "Nord",
    "gruvbox-dark": "Gruvbox Dark",
    "rose-pine": "Rosé Pine",
    "solarized-light": "Solarized Light",
    system: "System Auto",
  };

  const previewWindow = document.getElementById("live-loupe-preview");
  const themeBadge = document.getElementById("ll-theme-badge");
  const themeButtons = document.querySelectorAll("[data-theme-select]");
  const systemDarkQuery = window.matchMedia("(prefers-color-scheme: dark)");
  let activeThemeSelection = "dark";

  function applyLiveTheme(themeId) {
    activeThemeSelection = themeId;
    const effective =
      themeId === "system" ? (systemDarkQuery.matches ? "dark" : "light") : themeId;

    if (previewWindow) {
      previewWindow.setAttribute("data-loupe-theme", effective);
    }
    if (themeBadge) {
      themeBadge.textContent =
        themeId === "system"
          ? `System (${effective === "dark" ? "Obsidian Dark" : "Daylight Light"})`
          : THEME_LABELS[themeId] || themeId;
    }

    themeButtons.forEach((btn) => {
      const isMatch = btn.getAttribute("data-theme-select") === themeId;
      btn.classList.toggle("active", isMatch);
      btn.setAttribute("aria-checked", String(isMatch));
    });
  }

  themeButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-theme-select");
      if (id) applyLiveTheme(id);
    });
  });

  systemDarkQuery.addEventListener("change", () => {
    if (activeThemeSelection === "system") {
      applyLiveTheme("system");
    }
  });

  /* ========================================================================
     6. Agent CLI Tabs & One-Click Copy Buttons
     ======================================================================== */
  const cliTabs = document.querySelectorAll("[data-cli-tab]");
  const cliPanels = document.querySelectorAll("[data-cli-panel]");

  cliTabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.getAttribute("data-cli-tab");
      cliTabs.forEach((t) => {
        const match = t.getAttribute("data-cli-tab") === target;
        t.classList.toggle("active", match);
        t.setAttribute("aria-selected", String(match));
      });
      cliPanels.forEach((panel) => {
        panel.classList.toggle("active", panel.getAttribute("data-cli-panel") === target);
      });
    });
  });

  async function copyToClipboard(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      await navigator.clipboard.writeText(text);
      return;
    }
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    document.body.removeChild(ta);
  }

  document.querySelectorAll(".copy-btn").forEach((btn) => {
    let timer = null;
    btn.addEventListener("click", async () => {
      const text = btn.getAttribute("data-copy") || "";
      if (!text) return;
      try {
        await copyToClipboard(text);
        const label = btn.querySelector("span");
        const original = label ? label.textContent : "Copy";
        btn.classList.add("copied");
        if (label) label.textContent = "Copied!";
        clearTimeout(timer);
        timer = setTimeout(() => {
          btn.classList.remove("copied");
          if (label) label.textContent = original;
        }, 1800);
      } catch {
        // Ignore clipboard denial silently
      }
    });
  });

  /* ========================================================================
     7. Scroll Reveal & Mobile Navigation
     ======================================================================== */
  const reveals = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window) {
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add("is-visible");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -32px 0px" }
    );
    reveals.forEach((el) => observer.observe(el));
  } else {
    reveals.forEach((el) => el.classList.add("is-visible"));
  }

  const navToggle = document.getElementById("nav-toggle");
  const navLinks = document.getElementById("nav-links");
  if (navToggle && navLinks) {
    navToggle.addEventListener("click", () => {
      const open = navLinks.classList.toggle("open");
      navToggle.setAttribute("aria-expanded", String(open));
    });
    navLinks.querySelectorAll("a").forEach((link) => {
      link.addEventListener("click", () => {
        navLinks.classList.remove("open");
        navToggle.setAttribute("aria-expanded", "false");
      });
    });
  }
})();
