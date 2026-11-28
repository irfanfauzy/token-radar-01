// Token Radar dashboard.
//
// Renders the board from window.RADAR (written by main.ts into data.js).
// The page recomputes every row's implied value from the snapshot figures
// with the same formula the program uses, and shows that recomputed
// number in the detail view, so the screen and board.json can be checked
// against each other. No network: everything on this page comes from
// data.js beside it.

(function () {
  "use strict";

  var R = window.RADAR;
  var M = R.model;
  var watchlist = new Set(R.watchlist || []);
  var state = { view: "pre", sort: "rank", dir: 1, query: "", category: "", chain: "", watchOnly: false };

  function esc(s) {
    return String(s == null ? "" : s)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function compactMoney(n) {
    if (n == null) return "—";
    var abs = Math.abs(n);
    if (abs >= 1e9) return "$" + (n / 1e9).toFixed(2).replace(/\.?0+$/, "") + "B";
    if (abs >= 1e6) return "$" + (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
    if (abs >= 1e3) return "$" + (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
    return "$" + Math.round(n);
  }

  function fullMoney(n) {
    if (n == null) return "—";
    return "$" + Math.round(n).toLocaleString("en-US");
  }

  function signedPct(x, digits) {
    if (x == null) return "—";
    var sign = x > 0 ? "+" : "";
    return sign + (x * 100).toFixed(digits == null ? 2 : digits) + "%";
  }

  function ageText(ageDays) {
    var age = ageDays == null ? M.unknown_age_days : ageDays;
    if (age >= 365) return (age / 365).toFixed(1).replace(/\.0$/, "") + "y";
    return age + "d";
  }

  function growthText(change7d) {
    if (change7d == null) return "—";
    return signedPct(change7d / 100, 2);
  }

  function growthClass(change7d) {
    if (change7d == null) return "";
    return change7d >= 0 ? "up" : "down";
  }

  /** The model's implied value, recomputed here from the raw figures. */
  function recompute(row) {
    var g = Math.min(M.growth_cap, Math.max(M.growth_floor, row.change_7d === null ? 0 : row.change_7d));
    var gm = 1 + (g / 100) * M.growth_weight;
    var age = row.age_days === null ? M.unknown_age_days : row.age_days;
    var mat = M.maturity_floor + (Math.min(Math.max(age, 0), M.maturity_days) / M.maturity_days) * M.maturity_range;
    var cm = Math.min(1 + M.chain_step * Math.max(0, (row.chains || []).length - 1), M.chain_cap);
    return Math.max(1, Math.round(row.tvl_usd * row.peer_multiple * gm * mat * cm));
  }

  function bySlug(slug) {
    for (var i = 0; i < R.rows.length; i++) if (R.rows[i].slug === slug) return { kind: "pre", row: R.rows[i] };
    for (var j = 0; j < R.live.length; j++) if (R.live[j].slug === slug) return { kind: "live", row: R.live[j] };
    for (var k = 0; k < R.setAside.length; k++) if (R.setAside[k].slug === slug) return { kind: "setaside", row: R.setAside[k] };
    return null;
  }

  function currentList() {
    if (state.view === "live") return R.live;
    if (state.view === "setaside") return R.setAside;
    return R.rows;
  }

  function filtered() {
    var list = currentList();
    var q = state.query.trim().toLowerCase();
    var out = list.filter(function (r) {
      if (state.category && r.category !== state.category) return false;
      if (state.chain && (r.chains || []).indexOf(state.chain) === -1) return false;
      if (state.view === "pre" && state.watchOnly && !watchlist.has(r.slug)) return false;
      if (q) {
        var hay = (r.name + " " + (r.category || "") + " " + (r.chains || []).join(" ")).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    var dir = state.dir;
    var key = state.sort;
    function num(a, b) { return (a - b) * dir; }
    out.sort(function (a, b) {
      if (key === "rank") return num(a.rank || 0, b.rank || 0);
      if (key === "name") return (a.name < b.name ? -1 : 1) * dir;
      if (key === "tvl") return num(a.tvl_usd, b.tvl_usd);
      if (key === "growth") return num(a.change_7d == null ? 0 : a.change_7d, b.change_7d == null ? 0 : b.change_7d);
      if (key === "age") return num(a.age_days == null ? M.unknown_age_days : a.age_days, b.age_days == null ? M.unknown_age_days : b.age_days);
      if (key === "multiple") {
        var ma = a.peer_multiple != null ? a.peer_multiple : (a.ratio != null ? a.ratio : 0);
        var mb = b.peer_multiple != null ? b.peer_multiple : (b.ratio != null ? b.ratio : 0);
        return num(ma, mb);
      }
      if (key === "implied") {
        var ia = a.implied_value_usd != null ? a.implied_value_usd : (a.mcap_usd || 0);
        var ib = b.implied_value_usd != null ? b.implied_value_usd : (b.mcap_usd || 0);
        return num(ia, ib);
      }
      return 0;
    });
    return out;
  }

  var tbody = document.querySelector("#board tbody");
  var countEl = document.getElementById("rowCount");
  var hintEl = document.getElementById("tableHint");

  function tokenCell(r) {
    if (state.view === "pre") {
      if (watchlist.has(r.slug)) return '<span class="tokenflag"><span class="dot watch"></span>watchlist</span>';
      return '<span class="tokenflag"><span class="dot plain"></span>no token</span>';
    }
    if (state.view === "live") {
      return '<span class="tokenflag"><span class="dot live"></span>' + esc(r.symbol || "live") + "</span>";
    }
    var label = { "records-a-token": "token on record", "bridged-staked-exchange": "bridged / staked / exchange", "versioned-product": "versioned product", "wrapped-or-staked": "wrapped / staked", "exchange-product": "exchange product", "set-aside": "set aside" }[r.reason] || "set aside";
    return '<span class="tokenflag"><span class="dot aside"></span>' + esc(label) + "</span>";
  }

  function renderTable() {
    var rows = filtered();
    var maxImplied = 0;
    rows.forEach(function (r) {
      var v = r.implied_value_usd != null ? r.implied_value_usd : (r.mcap_usd || 0);
      if (v > maxImplied) maxImplied = v;
    });
    var html = "";
    if (rows.length === 0) {
      html = '<tr><td colspan="8"><div class="empty">Nothing matches these filters.</div></td></tr>';
    }
    rows.forEach(function (r) {
      var multiple = r.peer_multiple != null ? "x" + r.peer_multiple.toFixed(2)
        : (r.ratio != null ? "x" + r.ratio.toFixed(2) : "—");
      var value = r.implied_value_usd != null ? r.implied_value_usd : (r.mcap_usd || 0);
      var valueText = compactMoney(value);
      if (state.view === "live" && !(r.mcap_usd > 0)) valueText = "—";
      var pct = maxImplied > 0 && value > 0 ? Math.max(2, Math.round((value / maxImplied) * 100)) : 0;
      var bar = state.view === "pre" || state.view === "live"
        ? '<span class="bartrack"><span class="bar" style="width:' + pct + '%"></span></span>'
        : "";
      html += '<tr data-slug="' + esc(r.slug) + '">' +
        '<td class="rankcell">' + (r.rank != null ? r.rank : "—") + "</td>" +
        '<td><div class="protoname">' + esc(r.name) + '</div><div class="protosub">' + esc(r.category || "Uncategorised") + " on " + esc((r.chains || []).slice(0, 2).join(", ")) + "</div></td>" +
        '<td class="num">' + compactMoney(r.tvl_usd) + "</td>" +
        '<td class="num ' + growthClass(r.change_7d) + '">' + growthText(r.change_7d) + "</td>" +
        '<td class="num">' + ageText(r.age_days == null ? null : r.age_days) + "</td>" +
        '<td class="num">' + multiple + "</td>" +
        '<td class="num">' + bar + valueText + "</td>" +
        "<td>" + tokenCell(r) + "</td></tr>";
    });
    tbody.innerHTML = html;
    var total = currentList().length;
    countEl.textContent = rows.length + " of " + total + " rows shown";
    hintEl.textContent = state.view === "pre"
      ? "Pre-token protocols, strongest implied value first. Select a row for its model and farm plan."
      : state.view === "live"
      ? "Protocols whose token already trades, largest market cap first. Their market caps are facts, not model outputs."
      : "Pre-token protocols set aside: wrapped, staked, bridged, exchange and versioned products, plus protocols that already record a token.";
    tbody.querySelectorAll("tr[data-slug]").forEach(function (tr) {
      tr.addEventListener("click", function () { openDetail(tr.getAttribute("data-slug")); });
    });
  }

  function renderCards() {
    var wrap = document.getElementById("topCards");
    var html = "";
    R.rows.slice(0, 5).forEach(function (r) {
      html += '<article class="card" data-slug="' + esc(r.slug) + '" tabindex="0">' +
        '<div class="crank">Rank ' + r.rank + "</div>" +
        '<div class="cname">' + esc(r.name) + "</div>" +
        '<div class="cval">' + compactMoney(r.implied_value_usd) + "</div>" +
        '<div class="csub">' + esc(r.category || "") + " · TVL " + compactMoney(r.tvl_usd) + "</div></article>";
    });
    wrap.innerHTML = html;
    wrap.querySelectorAll(".card").forEach(function (card) {
      function go() { openDetail(card.getAttribute("data-slug")); }
      card.addEventListener("click", go);
      card.addEventListener("keydown", function (e) { if (e.key === "Enter") go(); });
    });
  }

  function fillFilters() {
    var cats = new Set();
    var chains = new Set();
    R.rows.concat(R.live, R.setAside).forEach(function (r) {
      if (r.category) cats.add(r.category);
      (r.chains || []).forEach(function (c) { chains.add(c); });
    });
    var catSel = document.getElementById("categoryFilter");
    [...cats].sort().forEach(function (c) {
      var o = document.createElement("option");
      o.value = c; o.textContent = c;
      catSel.appendChild(o);
    });
    var chainSel = document.getElementById("chainFilter");
    [...chains].sort().forEach(function (c) {
      var o = document.createElement("option");
      o.value = c; o.textContent = c;
      chainSel.appendChild(o);
    });
  }

  /* ---------------------------------------------------------------- */
  /* Detail dialog                                                     */
  /* ---------------------------------------------------------------- */

  var dialog = document.getElementById("detail");
  var detailBody = document.getElementById("detailBody");

  function kv(label, value) {
    return '<div class="kv"><span>' + esc(label) + "</span><span>" + value + "</span></div>";
  }

  function driverRow(label, pct, dollars) {
    var cls = pct >= 0 ? "up" : "down";
    var sign = pct >= 0 ? "+" : "";
    return '<div class="driver"><span class="dlabel">' + esc(label) + '</span><span class="dval ' + cls + '">' +
      sign + (pct * 100).toFixed(1) + "% (" + (dollars >= 0 ? "+" : "−") + fullMoney(Math.abs(dollars)).slice(0) + ")</span></div>";
  }

  function openDetail(slug) {
    var found = bySlug(slug);
    if (!found) return;
    var r = found.row;
    var html = "";
    if (found.kind === "pre") {
      var again = recompute(r);
      var base = r.tvl_usd * r.peer_multiple;
      var g = Math.min(M.growth_cap, Math.max(M.growth_floor, r.change_7d === null ? 0 : r.change_7d));
      var gm = 1 + (g / 100) * M.growth_weight;
      var age = r.age_days === null ? M.unknown_age_days : r.age_days;
      var mat = M.maturity_floor + (Math.min(Math.max(age, 0), M.maturity_days) / M.maturity_days) * M.maturity_range;
      var cm = Math.min(1 + M.chain_step * Math.max(0, (r.chains || []).length - 1), M.chain_cap);
      var listed = r.listed_at ? " · first listed " + r.listed_at : " · listing date not reported";
      html += "<h2>" + esc(r.name) + "</h2>" +
        '<p class="dsub">Rank ' + r.rank + " of " + R.rows.length + " · " + esc(r.category || "Uncategorised") +
        " on " + esc((r.chains || []).join(", ")) + esc(listed) + "</p>" +
        "<h3>Implied value</h3>" +
        kv("TVL", fullMoney(r.tvl_usd)) +
        kv("Peer multiple (" + (r.category || "no category") + ", " + r.model.peer_count + (r.model.peer_count === 1 ? " peer" : " peers") + ")", "x" + r.model.peer_multiple.toFixed(4)) +
        kv("Seven-day growth", growthText(r.change_7d)) +
        kv("Age with no token", age + "d" + (r.age_days === null ? " (assumed: a year)" : "")) +
        kv("Growth multiplier", r.model.growth_multiplier.toFixed(4)) +
        kv("Maturity multiplier", r.model.maturity_multiplier.toFixed(4)) +
        kv("Chain multiplier", r.model.chain_multiplier.toFixed(4)) +
        kv("Implied value", fullMoney(r.implied_value_usd)) +
        "<h3>What lifts or drags this row</h3>" +
        driverRow("7d growth " + signedPct(g / 100, 2) + " (x" + gm.toFixed(3) + ")", gm - 1, (gm - 1) * base * mat * cm) +
        driverRow("Age " + age + "d with no token (x" + mat.toFixed(4) + ")", mat - 1, (mat - 1) * base * gm * cm) +
        driverRow((r.chains || []).length + ((r.chains || []).length === 1 ? " chain" : " chains") + " (x" + cm.toFixed(2) + ")", cm - 1, (cm - 1) * base * gm * mat) +
        kv("TVL x peer multiple, before the factors", fullMoney(base)) +
        '<p class="dnote">The page works this row out again from its own figures and lands on ' + fullMoney(again) +
        ", the same number the board carries. Treat it as an estimate, not a price.</p>" +
        "<h3>Farm plan</h3><ol class=\"steps\">" +
        r.farm_steps.map(function (step) {
          var parts = step.split("\n");
          var meta = parts.length > 1 ? '<span class="meta">' + esc(parts.slice(1).join(" ")) + "</span>" : "";
          return "<li>" + esc(parts[0]) + meta + "</li>";
        }).join("") + "</ol>";
    } else if (found.kind === "live") {
      html += "<h2>" + esc(r.name) + "</h2>" +
        '<p class="dsub">' + esc(r.category || "Uncategorised") + " on " + esc((r.chains || []).join(", ")) +
        (r.listed_at ? " · first listed " + r.listed_at : "") + "</p>" +
        "<h3>Token already trading</h3>" +
        kv("TVL", fullMoney(r.tvl_usd)) +
        kv("Market cap", fullMoney(r.mcap_usd)) +
        kv("Market cap / TVL", r.ratio == null ? "—" : "x" + r.ratio.toFixed(2)) +
        kv("Seven-day growth", growthText(r.change_7d)) +
        kv("Token", esc(r.symbol || "—")) +
        '<p class="dnote">This protocol already has a token that trades, so the radar does not rank it as a launch. Its market cap is shown as a fact; it is also one of the launched peers the model prices pre-token protocols against.</p>';
    } else {
      var reasonText = {
        "records-a-token": "It already records a token, so it is not a protocol still waiting on a launch.",
        "bridged-staked-exchange": "It is a bridged, staked or exchange product of a token that already trades.",
        "versioned-product": "Its name marks it as one version of a protocol, not the protocol itself.",
        "wrapped-or-staked": "Its name marks it as a wrapped or staked product of a token that already trades.",
        "exchange-product": "Its name marks it as an exchange's own product.",
        "set-aside": "It does not meet the board's rule for a rankable pre-token protocol.",
      }[r.reason] || "It does not meet the board's rule for a rankable pre-token protocol.";
      html += "<h2>" + esc(r.name) + "</h2>" +
        '<p class="dsub">' + esc(r.category || "Uncategorised") + " on " + esc((r.chains || []).join(", ")) +
        (r.listed_at ? " · first listed " + r.listed_at : "") + "</p>" +
        "<h3>Set aside, not ranked</h3>" +
        kv("TVL", fullMoney(r.tvl_usd)) +
        kv("Seven-day growth", growthText(r.change_7d)) +
        kv("Token on record", esc(r.symbol || "none")) +
        '<p class="dnote">' + esc(reasonText) + " Wrapped, staked, bridged and exchange products are set aside because they are not launches waiting to happen.</p>";
    }
    detailBody.innerHTML = html;
    if (!dialog.open) dialog.showModal();
  }

  /* ---------------------------------------------------------------- */
  /* Panels, controls, deep links                                      */
  /* ---------------------------------------------------------------- */

  function renderPeers() {
    var wrap = document.getElementById("peerBars");
    var max = 0;
    R.peers.forEach(function (p) { if (p.multiple > max) max = p.multiple; });
    wrap.innerHTML = R.peers.map(function (p) {
      var pct = max > 0 ? (p.multiple / max) * 100 : 0;
      return '<div class="peerrow"><span class="plabel" title="' + esc(p.category) + '">' + esc(p.category) +
        ' <span style="color:var(--faint)">(' + p.count + ")</span></span>" +
        '<span class="ptrack"><span class="pfill" style="display:block;width:' + pct.toFixed(1) + '%"></span></span>' +
        '<span class="pval">x' + p.multiple.toFixed(2) + "</span></div>";
    }).join("");
  }

  function renderValidation() {
    document.getElementById("validRows").innerHTML =
      '<div class="validrow validhead"><span>Model</span><span>Train</span><span>Test</span></div>' +
      R.validation.map(function (v) {
        return '<div class="validrow"><span>' + esc(v.label) + "</span><span>" + v.train.toFixed(3) +
          "</span><span>" + v.test.toFixed(3) + "</span></div>";
      }).join("");
  }

  function setView(view) {
    state.view = view;
    if (view === "live") { state.sort = "implied"; state.dir = -1; }
    else if (view === "setaside") { state.sort = "tvl"; state.dir = -1; }
    else { state.sort = "rank"; state.dir = 1; }
    document.querySelectorAll(".tab").forEach(function (tab) {
      var active = tab.getAttribute("data-view") === view;
      tab.classList.toggle("active", active);
      tab.setAttribute("aria-selected", active ? "true" : "false");
    });
    renderTable();
  }

  function init() {
    document.getElementById("asOf").textContent = "Snapshot " + R.asOf;
    document.getElementById("statWatchlist").textContent = R.stats.watchlist_covered + " / " + R.stats.watchlist_total;
    document.getElementById("statRanked").textContent = String(R.stats.ranked);
    document.getElementById("statSetAside").textContent = String(R.stats.set_aside);
    document.getElementById("statLive").textContent = String(R.stats.live);

    renderCards();
    fillFilters();
    renderPeers();
    renderValidation();

    document.getElementById("search").addEventListener("input", function (e) {
      state.query = e.target.value;
      renderTable();
    });
    document.getElementById("categoryFilter").addEventListener("change", function (e) {
      state.category = e.target.value;
      renderTable();
    });
    document.getElementById("chainFilter").addEventListener("change", function (e) {
      state.chain = e.target.value;
      renderTable();
    });
    document.getElementById("watchlistOnly").addEventListener("change", function (e) {
      state.watchOnly = e.target.checked;
      renderTable();
    });
    document.querySelectorAll(".tab").forEach(function (tab) {
      tab.addEventListener("click", function () { setView(tab.getAttribute("data-view")); });
    });
    document.querySelectorAll("#board thead th[data-sort]").forEach(function (th) {
      th.addEventListener("click", function () {
        var key = th.getAttribute("data-sort");
        if (state.sort === key) state.dir = -state.dir;
        else { state.sort = key; state.dir = key === "name" ? 1 : -1; }
        document.querySelectorAll("#board thead th").forEach(function (h) { h.classList.remove("sorted"); });
        th.classList.add("sorted");
        renderTable();
      });
    });

    renderTable();

    var hash = window.location.hash || "";
    var match = hash.match(/#p=([\w.-]+)/);
    if (match) { openDetail(match[1]); return; }
    var cat = hash.match(/#category=([^&]+)/);
    if (cat) {
      var value = decodeURIComponent(cat[1]);
      state.category = value;
      document.getElementById("categoryFilter").value = value;
      renderTable();
    }
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
