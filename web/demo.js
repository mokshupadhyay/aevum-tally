// Demo autopilot for recording the walkthrough video. Loaded only when the URL ends in #autoplay (see index.html).
// It plays the app at a steady pace so the presenter can talk over it. It signs nothing and sends no transaction:
// it only fills the page's own boxes and presses its own buttons. Space starts it, Esc stops it.
// Pace: #autoplay (normal), #autoplay-1.5 (slower, 50% longer pauses), #autoplay-0.1 (fast, for testing).
(() => {
  const PACE = Number((location.hash.match(/^#autoplay-([\d.]+)/) || [])[1]) || 1;
  const RAW = "https://raw.githubusercontent.com/mokshupadhyay/aevum-tally/main/examples/";
  const WALLET = "0x16E6f67157EAe5831619F551CAac5ccdC1348E0D";
  const CONTRACT = "0x9E356298285cf1b39e89F03d4C45137ea6BAb0d9";
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms * PACE));
  const log = (m) => { (window.__demoLog = window.__demoLog || []).push(m); console.log("[demo]", m); };
  let stopped = false;
  let started = false;
  const files = {};

  // Load the three statements before starting, so the recording has no waiting in it.
  const preload = Promise.all(["testnet-statement", "demo-edited-statement", "demo-forged-statement", "../examples/demo-invoices"].map(async (n) => {
    const url = n.startsWith("../") ? RAW + n.slice(12) + ".csv" : RAW + n + ".json";
    files[n] = await fetch(url).then((r) => { if (!r.ok) throw new Error(`${url} ${r.status}`); return r.text(); });
  })).then(() => log("files loaded"), (e) => log("PRELOAD FAILED " + e.message));

  const scrollTo = async (el, block = "center") => { el.scrollIntoView({ behavior: "smooth", block }); await sleep(1400); };
  const mark = (el, on = true) => { el.style.outline = on ? "3px solid #0f6b5c" : ""; el.style.outlineOffset = on ? "4px" : ""; };
  const setVal = (el, v) => { el.value = v; el.dispatchEvent(new Event("input", { bubbles: true })); };
  async function type(el, text, perChar = 35) {
    setVal(el, "");
    for (const ch of text) { if (stopped) return; setVal(el, el.value + ch); await sleep(perChar); }
  }
  const waitFor = async (f, ms = 90000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (stopped) return null; const v = f(); if (v) return v; await new Promise((r) => setTimeout(r, 300)); } return null; };
  const flagsBox = () => document.querySelector("#build-out .flag");
  async function check(stmt, contract, expect) {
    $("stmt").scrollIntoView({ behavior: "smooth", block: "start" }); await sleep(900);
    setVal($("stmt"), stmt); await sleep(1200);
    await type($("contract"), contract, 25); await sleep(500);
    mark($("verify-go")); await sleep(700);
    $("verify-go").click();
    const out = $("verify-out");
    await waitFor(() => /VERIFIED|FAILED|CONSISTENT|NOT ANCHORED|RETRACTED|Could not/.test(out.innerText), 60000);
    await scrollTo(out, "center");
    log("check result: " + out.innerText.replace(/\s+/g, " ").slice(0, 120) + (expect ? " (expected " + expect + ")" : ""));
    mark($("verify-go"), false);
  }

  async function play() {
    await preload;
    if (!files["testnet-statement"]) { log("cannot start: files missing"); return; }
    document.documentElement.style.scrollBehavior = "smooth";
    window.scrollTo({ top: 0, behavior: "smooth" });
    log("1 intro"); await sleep(20000);

    log("2 build");
    await scrollTo($("wallet"), "start"); await sleep(500);
    await type($("wallet"), WALLET, 40); await sleep(500);
    setVal($("blocks"), "790"); setVal($("toblock"), "5300963"); setVal($("large"), "0.25"); await sleep(1500);
    $("invoices").scrollIntoView({ behavior: "smooth", block: "center" }); await sleep(900);
    setVal($("invoices"), files["../examples/demo-invoices"]); await sleep(2000);
    mark($("build-go")); await sleep(800);
    $("build-go").click(); mark($("build-go"), false);
    const ok = await waitFor(() => flagsBox() && document.querySelector("#build-out table"), 120000);
    if (!ok) { log("BUILD DID NOT FINISH (RPC slow?). Press Esc, reload, try again."); return; }
    log("built");

    log("3 flags");
    const first = document.querySelector("#build-out .stats");
    await scrollTo(first, "start"); await sleep(9000);
    const all = [...document.querySelectorAll("#build-out .flag")];
    // The three the script talks about: the duplicate, the overpayment, the split payment.
    const pick = [/already paid/i, /overpaid/i, /split payment/i].map((re) => all.find((f) => re.test(f.innerText))).filter(Boolean);
    const flags = pick.length === 3 ? pick : all.slice(0, 3);
    for (const f of flags) { if (stopped) return; mark(f); await scrollTo(f, "center"); await sleep(9000); mark(f, false); }

    log("4 ledger");
    const table = document.querySelector("#build-out table");
    await scrollTo(table, "start"); await sleep(5000);
    const hot = table.querySelector("tr.hot"); if (hot) { mark(hot); await scrollTo(hot, "center"); await sleep(7000); mark(hot, false); }

    log("5 fingerprint");
    const root = document.querySelector("#build-out code.root");
    await scrollTo(root, "center"); mark(root); await sleep(12000); mark(root, false);

    log("6 verified");
    await check(files["testnet-statement"], CONTRACT, "VERIFIED"); await sleep(12000);
    log("7 edited");
    await check(files["demo-edited-statement"], CONTRACT, "FAILED"); await sleep(12000);
    log("8 forged, local only");
    $("stmt").scrollIntoView({ behavior: "smooth", block: "start" }); await sleep(900);
    setVal($("stmt"), files["demo-forged-statement"]); setVal($("contract"), ""); await sleep(1500);
    $("verify-go").click();
    await waitFor(() => /CONSISTENT|FAILED/.test($("verify-out").innerText), 30000);
    await scrollTo($("verify-out"), "center"); log("local: " + $("verify-out").innerText.replace(/\s+/g, " ").slice(0, 100)); await sleep(14000);
    log("9 forged, against the chain");
    await check(files["demo-forged-statement"], CONTRACT, "NOT ANCHORED"); await sleep(12000);

    log("10 end");
    window.scrollTo({ top: document.body.scrollHeight, behavior: "smooth" });
    log("DONE. Now show the explorer pages and the README by hand.");
  }

  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { stopped = true; log("stopped"); return; }
    if (e.code === "Space" && !started && !/INPUT|TEXTAREA/.test((document.activeElement || {}).tagName || "")) {
      e.preventDefault(); started = true; play().catch((err) => log("ERROR " + err.message));
    }
  });
  log("autopilot ready: press Space to start, Esc to stop");
})();
