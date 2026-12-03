/* Flybit Composer - the About window: product, version, maker and contact. */
"use strict";

const APP = {
  name: "Flybit Composer", version: "1.0.0", build: "2026.12.01", channel: "Stable",
  company: "Flybit Dynamics Pvt Ltd", email: "flybitdynamics@gmail.com", phone: "+91 92274 28262", tel: "+919227428262",
  address: ["511 Satyamev Eminence", "Science City Road, Sola", "Ahmedabad 380060, India"],
};

function aboutDialog() {
  const row = (label, value) => el("div", { class: "about-row" }, el("span", {}, label), el("b", {}, value));
  const link = (icon, text, href) => el("a", { class: "about-link", href }, el("i", {}, icon), el("span", {}, text));
  const copy = el("button", { class: "btn ghost", onclick: async () => {
    const text = `${APP.name} ${APP.version} (build ${APP.build})\n${APP.company}\n${APP.email}\n${APP.phone}\n${APP.address.join(", ")}`;
    try { await navigator.clipboard.writeText(text); toast("Details copied.", true); } catch (e) { toast("Could not copy."); }
  } }, "Copy details");
  showModal(
    el("div", { class: "about-hero" },
      el("div", { class: "about-stars" }), el("div", { class: "about-stars far" }),
      el("img", { class: "about-logo", src: "flybit-logo-light.png", alt: "Flybit Dynamics" }),
      el("div", { class: "about-product" }, "COMPOSER"),
      el("div", { class: "about-tag" }, "Drone light show design studio"),
      el("div", { class: "about-pill" }, `Version ${APP.version}`)),
    el("div", { class: "about-body" },
      el("div", { class: "about-col" },
        el("h3", {}, "Software"),
        row("Product", APP.name), row("Version", APP.version), row("Build", APP.build), row("Release", APP.channel),
        row("Show engine", "Blender + Skybrush Studio"),
        row("Flight preview", typeof SKY !== "undefined" && SKY.ok ? "Night scene (WebGL 2)" : "Standard view")),
      el("div", { class: "about-col" },
        el("h3", {}, "Contact"),
        link("✉", APP.email, "mailto:" + APP.email),
        link("✆", APP.phone, "tel:" + APP.tel),
        el("div", { class: "about-link still" }, el("i", {}, "⌖"),
          el("span", {}, el("b", {}, APP.company), ...APP.address.map((line) => el("div", {}, line)))))),
    el("div", { class: "about-foot" },
      el("div", {},
        el("div", { class: "about-copy" }, `© ${new Date().getFullYear()} ${APP.company}. All rights reserved.`),
        el("div", { class: "about-legal" }, "Blender is a trademark of the Blender Foundation. Skybrush is a trademark of CollMot Robotics Ltd. Flybit Composer is an independent product and is not affiliated with either.")),
      el("div", { class: "actions" }, copy, el("button", { class: "btn primary", onclick: hideModal }, "Close"))));
  $("modalCard").classList.add("about");
}

(() => {
  const brand = document.querySelector(".brand");
  brand.title = "About Flybit Composer"; brand.classList.add("clickable");
  brand.append(Object.assign(document.createElement("span"), { className: "version-chip", textContent: "v" + APP.version }));
  brand.onclick = aboutDialog;
  document.title = `${APP.name} ${APP.version}`;
})();
