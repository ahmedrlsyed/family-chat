(function () {
  "use strict";
  var sb = window.supabaseBundle.createClient(window.FAMILY_CHAT.url, window.FAMILY_CHAT.key, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
  var $ = function (s) { return document.querySelector(s); };

  var me = null, members = [], convs = [], lastByConv = {}, current = null;
  var channel = null, urlCache = {}, pollTimer = null, seenIds = {};

  function show(id) {
    Array.prototype.forEach.call(document.querySelectorAll(".screen"), function (s) { s.classList.add("hidden"); });
    document.getElementById(id).classList.remove("hidden");
  }
  function fmtTime(iso) {
    try {
      return new Intl.DateTimeFormat("ar-EG", { hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
    } catch (e) { return ""; }
  }
  function fmtDay(iso) {
    var d = new Date(iso), now = new Date();
    var same = d.toDateString() === now.toDateString();
    if (same) return "النهاردة";
    var y = new Date(now.getTime() - 864e5);
    if (d.toDateString() === y.toDateString()) return "امبارح";
    try { return new Intl.DateTimeFormat("ar-EG", { day: "numeric", month: "long" }).format(d); } catch (e) { return ""; }
  }
  function initial(name) { return (name || "؟").trim().charAt(0); }
  function err(msg) { $("#join-err").textContent = msg || ""; }
  function msgOf(e) {
    var m = (e && (e.message || e.error_description || e.details)) || "";
    if (m.indexOf("invalid_code") >= 0) return "الكود مش مظبوط أو اتستخدم قبل كده. راجع الحروف والأرقام وجرب تاني.";
    if (m.indexOf("invalid_name") >= 0) return "اكتب اسم صحيح";
    if (m.indexOf("removed") >= 0) return "تم إيقاف حسابك في الشات";
    if (m.indexOf("not_admin") >= 0) return "الحاجة دي للمسؤول بس";
    if (m.indexOf("Anonymous sign-ins are disabled") >= 0) return "الشات مش مظبوط، كلم أحمد";
    return "حصلت مشكلة، جرب تاني";
  }

  function normCode(v) {
    var s = (v || "").toString().toUpperCase();
    s = s.replace(/[\u0660-\u0669]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 1632 + 48); });
    s = s.replace(/[\u06F0-\u06F9]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 1776 + 48); });
    return s.replace(/[^A-Z0-9]/g, "");
  }

  // ---------- boot ----------
  async function boot() {
    var s = await sb.auth.getSession();
    if (!s.data.session) { show("screen-join"); return; }
    if (await loadMe()) { await openList(); } else { show("screen-join"); }
  }

  async function loadMe() {
    for (var i = 0; i < 3; i++) {
      var u = await sb.auth.getUser();
      if (!u.data || !u.data.user) return false;
      var r = await sb.from("members").select("id,display_name,is_admin,user_id").eq("user_id", u.data.user.id);
      if (!r.error) { me = (r.data && r.data[0]) || null; return !!me; }
      await new Promise(function (res) { setTimeout(res, 700); });
    }
    return false;
  }

  async function join() {
    var code = normCode($("#in-code").value);
    var name = $("#in-name").value.trim();
    if (!code || !name) { err("اكتب الكود والاسم"); return; }
    var btn = $("#btn-join");
    btn.disabled = true; err("");
    try {
      var s = await sb.auth.getSession();
      if (!s.data.session) {
        var a = await sb.auth.signInAnonymously();
        if (a.error) throw a.error;
      }
      var r = await sb.rpc("join_family", { p_code: code, p_name: name });
      if (r.error) throw r.error;
      if (!(await loadMe())) throw new Error("no member");
      await openList();
    } catch (e) {
      if (window.console && console.error) console.error("join failed:", e);
      err(msgOf(e));
    } finally {
      btn.disabled = false;
    }
  }

  // ---------- member list ----------
  async function openList() {
    show("screen-list");
    $("#me-name").textContent = me ? me.display_name : "";
    $("#btn-invite").classList.toggle("hidden", !(me && me.is_admin));
    $("#btn-logout").classList.toggle("hidden", !!(me && me.is_admin) === false && false);
    await refresh();
    renderList();
    subscribe();
  }

  async function refresh() {
    var m = await sb.from("members").select("id,display_name").order("display_name");
    members = m.data || [];
    var c = await sb.from("conversations").select("id,member_a,member_b");
    convs = c.data || [];
    var msgs = await sb.from("messages").select("conversation_id,body,photo_path,created_at,sender_id")
      .order("created_at", { ascending: false }).limit(300);
    lastByConv = {};
    (msgs.data || []).forEach(function (x) { if (!lastByConv[x.conversation_id]) lastByConv[x.conversation_id] = x; });
  }

  function convWith(memberId) {
    for (var i = 0; i < convs.length; i++) {
      var c = convs[i];
      if ((c.member_a === me.id && c.member_b === memberId) || (c.member_b === me.id && c.member_a === memberId)) return c;
    }
    return null;
  }

  function renderList() {
    var ul = $("#members-list");
    ul.innerHTML = "";
    var others = members.filter(function (m) { return m.id !== me.id; });
    if (!others.length) {
      var li = document.createElement("li");
      li.className = "empty";
      li.textContent = "لسه محدش تاني دخل. ابعتلهم الكود بتاعهم وهيبانوا هنا.";
      ul.appendChild(li);
      return;
    }
    others.sort(function (a, b) {
      var ca = convWith(a.id), cb = convWith(b.id);
      var ta = ca && lastByConv[ca.id] ? lastByConv[ca.id].created_at : "";
      var tb = cb && lastByConv[cb.id] ? lastByConv[cb.id].created_at : "";
      if (ta && !tb) return -1;
      if (!ta && tb) return 1;
      if (ta !== tb) return ta < tb ? 1 : -1;
      return a.display_name.localeCompare(b.display_name, "ar");
    });
    others.forEach(function (m) {
      var c = convWith(m.id);
      var last = c ? lastByConv[c.id] : null;
      var li = document.createElement("li");
      li.setAttribute("data-id", m.id);
      var av = document.createElement("div");
      av.className = "avatar"; av.textContent = initial(m.display_name);
      var meta = document.createElement("div");
      meta.className = "meta";
      var nm = document.createElement("div");
      nm.className = "name"; nm.textContent = m.display_name;
      var pv = document.createElement("div");
      pv.className = "prev";
      pv.textContent = last ? (last.body ? last.body : "📷 صورة") : "ابدأ الكلام";
      meta.appendChild(nm); meta.appendChild(pv);
      if (last) { var tm = document.createElement("div"); tm.className = "time"; tm.textContent = fmtDay(last.created_at) + " · " + fmtTime(last.created_at); meta.appendChild(tm); }
      li.appendChild(av); li.appendChild(meta);
      li.addEventListener("click", function () { openChat(m); });
      ul.appendChild(li);
    });
  }

  // ---------- chat ----------
  async function openChat(member) {
    var c = convWith(member.id);
    if (!c) {
      var r = await sb.rpc("open_conversation", { p_other: member.id });
      if (r.error) { alert(msgOf(r.error)); return; }
      c = { id: r.data, member_a: me.id, member_b: member.id };
      convs.push(c);
    }
    current = { conv: c, other: member };
    $("#chat-name").textContent = member.display_name;
    $("#btn-remove").classList.toggle("hidden", !(me && me.is_admin));
    show("screen-chat");
    seenIds = {};
    $("#messages").innerHTML = "";
    await loadMessages();
    $("#in-msg").focus();
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(function () { if (current) loadMessages(); }, 12000);
  }

  async function loadMessages() {
    if (!current) return;
    var r = await sb.from("messages")
      .select("id,conversation_id,sender_id,body,photo_path,created_at")
      .eq("conversation_id", current.conv.id)
      .order("created_at", { ascending: true })
      .limit(400);
    if (r.error || !r.data) return;
    var box = $("#messages");
    var lastDay = null;
    var frag = document.createDocumentFragment();
    for (var i = 0; i < r.data.length; i++) {
      var m = r.data[i];
      var day = fmtDay(m.created_at);
      if (day !== lastDay) {
        var d = document.createElement("div"); d.className = "day"; d.textContent = day;
        frag.appendChild(d); lastDay = day;
      }
      frag.appendChild(renderMessage(m));
      seenIds[m.id] = true;
    }
    box.innerHTML = "";
    box.appendChild(frag);
    box.scrollTop = box.scrollHeight;
  }

  function renderMessage(m) {
    var wrap = document.createElement("div");
    wrap.className = "msg " + (m.sender_id === me.id ? "mine" : "other");
    var b = document.createElement("div");
    b.className = "bubble";
    if (m.photo_path) {
      var img = document.createElement("img");
      img.alt = "صورة";
      img.src = "";
      img.style.background = "#e8f0ee";
      img.style.minHeight = "80px";
      signedUrl(m.photo_path).then(function (u) {
        if (u) { img.src = u; img.style.minHeight = "0"; img.addEventListener("click", function () { window.open(u, "_blank"); }); }
      });
      b.appendChild(img);
    }
    if (m.body) {
      var t = document.createElement("div");
      t.textContent = m.body;
      b.appendChild(t);
    }
    var tm = document.createElement("div");
    tm.className = "t"; tm.textContent = fmtTime(m.created_at);
    wrap.appendChild(b); wrap.appendChild(tm);
    return wrap;
  }

  async function signedUrl(path) {
    if (urlCache[path]) return urlCache[path];
    var r = await sb.storage.from("photos").createSignedUrl(path, 60 * 60 * 6);
    if (r.error || !r.data) return "";
    urlCache[path] = r.data.signedUrl;
    return urlCache[path];
  }

  async function sendText(e) {
    e.preventDefault();
    var input = $("#in-msg");
    var text = input.value.trim();
    if (!text || !current) return;
    input.value = "";
    var r = await sb.from("messages").insert({
      conversation_id: current.conv.id, sender_id: me.id, body: text
    }).select("id,conversation_id,sender_id,body,photo_path,created_at");
    if (r.error) { alert(msgOf(r.error)); input.value = text; return; }
    if (r.data && r.data[0] && !seenIds[r.data[0].id]) { seenIds[r.data[0].id] = true; appendMessage(r.data[0]); }
  }

  function appendMessage(m) {
    var box = $("#messages");
    var nearBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 120;
    box.appendChild(renderMessage(m));
    if (nearBottom || m.sender_id === me.id) box.scrollTop = box.scrollHeight;
  }

  async function sendPhoto(file) {
    if (!file || !current) return;
    var up = $("#uploading");
    up.classList.remove("hidden");
    try {
      var blob = await compress(file);
      var path = current.conv.id + "/" + Date.now() + "-" + Math.random().toString(36).slice(2, 8) + ".jpg";
      var r = await sb.storage.from("photos").upload(path, blob, { contentType: "image/jpeg", upsert: false });
      if (r.error) throw r.error;
      var ins = await sb.from("messages").insert({
        conversation_id: current.conv.id, sender_id: me.id, photo_path: path
      }).select("id,conversation_id,sender_id,body,photo_path,created_at");
      if (ins.error) throw ins.error;
      if (ins.data && ins.data[0] && !seenIds[ins.data[0].id]) { seenIds[ins.data[0].id] = true; appendMessage(ins.data[0]); }
    } catch (e) {
      alert("الصورة مبعتتش، جرب تاني");
    } finally {
      up.classList.add("hidden");
      $("#file").value = "";
    }
  }

  function compress(file) {
    return new Promise(function (resolve, reject) {
      var img = new Image();
      var url = URL.createObjectURL(file);
      img.onload = function () {
        var max = 1280;
        var w = img.naturalWidth, h = img.naturalHeight;
        if (w > max || h > max) {
          var k = Math.min(max / w, max / h);
          w = Math.round(w * k); h = Math.round(h * k);
        }
        var cv = document.createElement("canvas");
        cv.width = w; cv.height = h;
        cv.getContext("2d").drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        cv.toBlob(function (b) { b ? resolve(b) : reject(new Error("no blob")); }, "image/jpeg", 0.82);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error("bad image")); };
      img.src = url;
    });
  }

  // ---------- realtime ----------
  function subscribe() {
    if (channel) { sb.removeChannel(channel); channel = null; }
    channel = sb.channel("family-chat")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "messages" }, function (p) {
        var m = p.new;
        if (current && m.conversation_id === current.conv.id) {
          if (!seenIds[m.id]) { seenIds[m.id] = true; appendMessage(m); }
        }
        refresh().then(function () { if (current) renderList(); else renderList(); });
      })
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "members" }, function () {
        refresh().then(renderList);
      })
      .on("postgres_changes", { event: "UPDATE", schema: "public", table: "members" }, function () {
        refresh().then(renderList);
      })
      .subscribe();
  }

  // ---------- admin ----------
  async function newInvite() {
    var r = await sb.rpc("create_invite", { p_label: null, p_admin: false });
    if (r.error) { alert(msgOf(r.error)); return; }
    var out = $("#invite-out");
    out.textContent = r.data;
    out.classList.remove("hidden");
    if (navigator.clipboard) { try { await navigator.clipboard.writeText(r.data); } catch (e) {} }
  }

  async function removeOther() {
    if (!current || !me.is_admin) return;
    if (!confirm("تحذف " + current.other.display_name + " من الشات؟")) return;
    var r = await sb.rpc("remove_member", { p_member: current.other.id });
    if (r.error) { alert(msgOf(r.error)); return; }
    current = null;
    await refresh();
    renderList();
    show("screen-list");
  }

  async function logout() {
    if (channel) { sb.removeChannel(channel); channel = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    await sb.auth.signOut();
    me = null; current = null;
    show("screen-join");
  }

  // ---------- wire up ----------
  $("#btn-join").addEventListener("click", join);
  $("#in-code").addEventListener("keydown", function (e) { if (e.key === "Enter") join(); });
  $("#in-name").addEventListener("keydown", function (e) { if (e.key === "Enter") join(); });
  $("#btn-back").addEventListener("click", function () {
    current = null;
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
    show("screen-list");
    refresh().then(renderList);
  });
  $("#btn-remove").addEventListener("click", removeOther);
  $("#btn-invite").addEventListener("click", newInvite);
  $("#btn-logout").addEventListener("click", logout);
  $("#composer").addEventListener("submit", sendText);
  $("#file").addEventListener("change", function (e) { if (e.target.files && e.target.files[0]) sendPhoto(e.target.files[0]); });

  boot();
})();
