import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./config.js";

const RANKS = ["Member", "Homie", "Right Hand Man", "GF", "VIP", "Moderator", "Manager", "Co-Founder", "Founder"];
const SHOP_CATEGORIES = ["All", "Tags", "Titles", "Name colors", "Name effects", "Extras"];
const AUTH_ALIAS_DOMAIN = "example.com";
const LEGACY_AUTH_ALIAS_DOMAIN = "users.chatplace.invalid";
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const escapeHTML = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
}[char]));
const rankClass = (rank) => String(rank || "Member").toLowerCase().replace(/[^a-z]+/g, "-");
const rankLevel = (rank) => RANKS.indexOf(rank);
const rankLabel = (rank) => `<span class="rank-tag ${rankClass(rank)}">${escapeHTML(String(rank || "Member").toUpperCase())}</span>`;

let db;
let session;
let profile;
let profiles = [];
let channels = [];
let applications = [];
let suggestions = [];
let siteUpdates = [];
let communityLinks = [];
let linksLoaded = false;
let linksLoading = false;
let messages = [];
let shopItems = [];
let inventory = [];
let memberInventories = [];
let inventoryLoadedUserIds = new Set();
let profileLookupIds = new Set();
let moderationActions = [];
let presenceUsers = [];
let tycoonStatus;
let tycoonLoading = false;
let tycoonRefreshTimer;
let tycoonTab = "bosses";
let solitaireGame;
let solitaireSelection = null;
let activeGame = null;
let suggestionsLoaded = false;
let suggestionsLoading = false;
let updatesLoaded = false;
let updatesLoading = false;
let currentChannel = "general";
let activeView = "chat";
let selectedShopCategory = "All";
let leaderboardFilter = "All members";
let leaderboardMetric = "chatpoints";
let staffTab = "Members";
let authMode = "login";
let authMessage = "";
let authUsername = "";
let messageSubscription;
let presenceSubscription;
let notificationSubscription;
let notifications = [];
let pendingLoad = false;

const isStaff = () => rankLevel(profile?.rank) >= rankLevel("Moderator");
const canApprove = () => rankLevel(profile?.rank) >= rankLevel("Manager");
const isFounder = () => profile?.rank === "Founder";

function authEmailForUsername(username, domain = AUTH_ALIAS_DOMAIN) {
  const normalized = username.trim().toLowerCase();
  const encoded = btoa(normalized).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `user-${encoded}@${domain}`;
}

async function signInWithUsername(username, password) {
  const result = await db.auth.signInWithPassword({
    email: authEmailForUsername(username),
    password,
  });
  if (result.error?.code !== "invalid_credentials") return result;
  return db.auth.signInWithPassword({
    email: authEmailForUsername(username, LEGACY_AUTH_ALIAS_DOMAIN),
    password,
  });
}

function toast(message) {
  const element = document.createElement("div");
  element.className = "toast";
  element.textContent = message;
  $("#toast-region").append(element);
  window.setTimeout(() => element.remove(), 3500);
}

function showError(error, fallback) {
  console.error(fallback, error);
  toast(error?.message || fallback);
}

function avatar(user, extra = "") {
  const username = user?.username || "??";
  const initials = username.slice(0, 2).toUpperCase();
  const palette = ["#765ba8", "#a45c73", "#407d85", "#a56a45", "#545eaa", "#8051a4", "#5d8747"];
  const colorIndex = [...username].reduce((sum, character) => sum + character.charCodeAt(0), 0) % palette.length;
  const image = user?.avatar_url
    ? `<img src="${escapeHTML(user.avatar_url)}" alt="" />`
    : escapeHTML(initials);
  return `<span class="avatar ${extra}" style="background:linear-gradient(140deg,${palette[colorIndex]},#26243b)">${image}</span>`;
}

function renderAuth(message = authMessage) {
  $("#app-shell").classList.add("hidden");
  $("#auth-gate").classList.remove("hidden");
  const isConfigured = SUPABASE_URL.startsWith("https://")
    && !SUPABASE_URL.includes("YOUR_PROJECT")
    && SUPABASE_ANON_KEY
    && !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE");
  $("#auth-content").innerHTML = !isConfigured
    ? `<div class="page-eyebrow">One quick setup step</div><h1 class="page-title">Connect ChatPlace</h1>
      <p class="page-description">Add your Supabase project URL and publishable key to <code>config.js</code>, then run <code>supabase/schema.sql</code> in your Supabase SQL Editor. Setup instructions are in the README.</p>`
    : `<div class="page-eyebrow">Your community, your corner</div>
      <h1 class="page-title">${authMode === "login" ? "Welcome back" : "Find your people"}</h1>
      <p class="page-description">Chat, share a little, and make yourself at home.</p>
      <div class="auth-tabs"><button class="filter-chip ${authMode === "login" ? "active" : ""}" data-auth-mode="login">Sign in</button><button class="filter-chip ${authMode === "signup" ? "active" : ""}" data-auth-mode="signup">Create account</button></div>
      ${message ? `<div class="auth-notice">${escapeHTML(message)}</div>` : ""}
      <form id="auth-form">
        <div class="form-field"><label for="auth-username">Username</label><input id="auth-username" name="username" value="${escapeHTML(authUsername)}" minlength="3" maxlength="24" pattern="[A-Za-z0-9_ ]+" autocomplete="username" required placeholder="Letters, numbers, spaces, underscores" /></div>
        <div class="form-field"><label for="auth-password">Password</label><input id="auth-password" name="password" type="password" minlength="8" autocomplete="${authMode === "login" ? "current-password" : "new-password"}" required placeholder="At least 8 characters" /></div>
        <button class="primary-button auth-submit" type="submit">${authMode === "login" ? "Sign in to ChatPlace" : "Create your account"}</button>
      </form>
      <p class="auth-footnote">Username and password only. Save your password—email recovery is not available.</p>`;
  $$("[data-auth-mode]").forEach((button) => button.addEventListener("click", () => {
    authMode = button.dataset.authMode;
    authMessage = "";
    renderAuth();
  }));
  $("#auth-username")?.addEventListener("input", (event) => {
    authUsername = event.currentTarget.value;
  });
  $("#auth-form")?.addEventListener("submit", authenticate);
}

async function authenticate(event) {
  event.preventDefault();
  const form = new FormData(event.currentTarget);
  const username = String(form.get("username") || "").trim();
  authUsername = username;
  if (!/^[A-Za-z0-9_ ]{3,24}$/.test(username) || /  +/.test(username)) {
    toast("Use 3–24 letters, numbers, spaces, or underscores. Avoid double spaces.");
    return;
  }
  const email = authEmailForUsername(username);
  const password = String(form.get("password") || "");
  const submit = $(".auth-submit");
  submit.disabled = true;
  submit.textContent = "Please wait…";
  try {
    if (authMode === "signup") {
      const { data, error } = await db.auth.signUp({
        email,
        password,
        options: { data: { username } },
      });
      if (error) throw error;
      if (!data.session) {
        authMessage = "Account created, but email confirmation is still enabled in Supabase. Turn it off to use username and password.";
        let notice = $("#auth-error");
        if (!notice) {
          notice = document.createElement("div");
          notice.id = "auth-error";
          notice.className = "auth-notice";
          $("#auth-form")?.prepend(notice);
        }
        if (notice) notice.textContent = authMessage;
      } else {
        authMessage = "Your account is ready.";
      }
    } else {
      const { error } = await signInWithUsername(username, password);
      if (error) throw error;
    }
  } catch (error) {
    showError(error, "Could not authenticate.");
    authMessage = error.message || "Could not authenticate.";
    let notice = $("#auth-error");
    if (!notice) {
      notice = document.createElement("div");
      notice.id = "auth-error";
      notice.className = "auth-notice";
      $("#auth-form")?.prepend(notice);
    }
    if (notice) notice.textContent = authMessage;
  } finally {
    if (submit.isConnected) submit.disabled = false;
  }
}

async function logout() {
  const { error } = await db.auth.signOut();
  if (error) showError(error, "Could not sign out.");
}

async function closeRealtime() {
  if (messageSubscription) {
    await db.removeChannel(messageSubscription);
    messageSubscription = null;
  }
  if (presenceSubscription) {
    await db.removeChannel(presenceSubscription);
    presenceSubscription = null;
  }
  if (notificationSubscription) {
    await db.removeChannel(notificationSubscription);
    notificationSubscription = null;
  }
}

async function onSession(nextSession) {
  session = nextSession;
  if (!session) {
    profile = null;
    profiles = [];
    messages = [];
    notifications = [];
    memberInventories = [];
    inventory = [];
    inventoryLoadedUserIds = new Set();
    profileLookupIds = new Set();
    updateNotificationsBadge();
    await closeRealtime();
    authMessage = "";
    renderAuth();
    return;
  }
  if (pendingLoad) return;
  notifications = [];
  updateNotificationsBadge();
  pendingLoad = true;
  try {
    const { data: ownProfile, error } = await db.from("profiles")
      .select("id,username,avatar_url,rank,status,coins,gems,chatpoints")
      .eq("id", session.user.id).single();
    if (error) throw error;
    profile = ownProfile;
    let accountActive = profile.status === "active";
    if (accountActive) {
      const { data, error: accessError } = await db.rpc("is_current_user_active");
      if (accessError) throw accessError;
      accountActive = data;
    }
    if (!accountActive) {
      const unavailableReason = profile.status !== "active"
        ? `Your account is ${escapeHTML(profile.status)}.`
        : "Your account has a temporary ban. Try signing in again after it expires.";
      await closeRealtime();
      $("#app-shell").classList.add("hidden");
      $("#auth-gate").classList.remove("hidden");
      $("#auth-content").innerHTML = `<div class="page-eyebrow">Account unavailable</div><h1 class="page-title">You can't join ChatPlace right now</h1><p class="page-description">${unavailableReason} Contact a community administrator if you believe this is a mistake.</p><button class="secondary-button auth-signout" id="blocked-signout">Sign out</button>`;
      $("#blocked-signout").addEventListener("click", logout);
      return;
    }
    if (activeView === "staff" && !isStaff()) activeView = "chat";
    $("#auth-gate").classList.add("hidden");
    $("#app-shell").classList.remove("hidden");
    await loadCommunity();
    await subscribePresence();
    await subscribeMessages();
    try {
      await loadNotifications();
      await subscribeNotifications();
    } catch (notificationError) {
      showError(notificationError, "Could not load notifications.");
    }
    showView(activeView);
  } catch (error) {
    showError(error, "Could not load your ChatPlace account.");
    await db.auth.signOut();
  } finally {
    pendingLoad = false;
  }
}

async function loadCommunity() {
  const results = await Promise.all([
    db.from("profiles").select("id,username,avatar_url,rank,status,coins,gems,chatpoints").order("chatpoints", { ascending: false }),
    db.from("channels").select("slug").order("created_at", { ascending: true }),
    db.from("rank_applications").select("id,applicant_id,desired_rank,answer,status,created_at,reviewer_id").order("created_at", { ascending: false }),
    db.from("shop_items").select("id,name,description,category,price,currency,icon,effect_type,effect_value").eq("active", true),
    db.from("inventory").select("user_id,item_id,purchased_at").eq("user_id", profile.id).order("purchased_at", { ascending: false }),
  ]);
  const failed = results.find((result) => result.error);
  if (failed) throw failed.error;
  [profiles, channels, applications, shopItems] = results.slice(0, 4).map((result) => result.data);
  memberInventories = [
    ...memberInventories.filter((item) => item.user_id !== profile.id),
    ...results[4].data,
  ];
  inventory = memberInventories.filter((item) => item.user_id === profile.id).map((item) => item.item_id);
  inventoryLoadedUserIds.add(profile.id);
  profile = profiles.find((item) => item.id === session.user.id) || profile;
  if (!channels.some((channel) => channel.slug === currentChannel)) currentChannel = channels[0]?.slug || "general";
  renderSidebarChannels();
  updateWallet();
}

async function loadModerationActions() {
  if (!isStaff()) return;
  const { data, error } = await db.from("moderation_actions")
    .select("id,actor_id,target_id,action,reason,created_at,expires_at")
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  moderationActions = data;
}

async function loadNotifications() {
  const { data, error } = await db.from("notifications")
    .select("id,event_type,message,created_at,read_at")
    .eq("recipient_id", profile.id)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw error;
  notifications = data;
  updateNotificationsBadge();
}

function updateNotificationsBadge() {
  const badge = $("#notification-count");
  if (!badge) return;
  const unread = notifications.filter((notification) => !notification.read_at).length;
  badge.textContent = unread > 9 ? "9+" : String(unread);
  badge.classList.toggle("hidden", unread === 0);
  $("#notification-button")?.setAttribute("aria-label", unread ? `Notifications, ${unread} unread` : "Notifications");
}

async function subscribeNotifications() {
  if (notificationSubscription) await db.removeChannel(notificationSubscription);
  notificationSubscription = db.channel(`notifications:${profile.id}`)
    .on("postgres_changes", {
      event: "INSERT", schema: "public", table: "notifications", filter: `recipient_id=eq.${profile.id}`,
    }, (payload) => {
      notifications = [payload.new, ...notifications].slice(0, 50);
      updateNotificationsBadge();
      toast(`New notification: ${payload.new.message}`);
    })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("Notifications could not connect in real time.");
    });
}

async function openNotifications() {
  try {
    await loadNotifications();
    const body = notifications.length
      ? `<div class="notification-list">${notifications.map((notification) => `<article class="notification-item ${notification.read_at ? "" : "unread"}"><strong>${escapeHTML(notification.message)}</strong><time>${escapeHTML(new Date(notification.created_at).toLocaleString())}</time></article>`).join("")}</div>`
      : '<div class="empty-state">You’re all caught up.</div>';
    const modal = showModal("Notifications", body, "Private updates about your account and community activity.");
    if (notifications.some((notification) => !notification.read_at)) {
      const { error } = await db.rpc("mark_notifications_read");
      if (error) {
        showError(error, "Could not mark notifications as read.");
        return;
      }
      notifications = notifications.map((notification) => ({ ...notification, read_at: notification.read_at || new Date().toISOString() }));
      updateNotificationsBadge();
    }
    return modal;
  } catch (error) {
    showError(error, "Could not load notifications.");
  }
}

function renderSidebarChannels() {
  $(".channel-list").innerHTML = channels.map((channel) =>
    `<button class="channel ${channel.slug === currentChannel ? "active" : ""}" data-channel="${escapeHTML(channel.slug)}"><span>#</span> ${escapeHTML(channel.slug)}</button>`
  ).join("");
  $$(".channel").forEach((button) => button.addEventListener("click", () => selectChannel(button.dataset.channel)));
}

function updateWallet() {
  $("#coin-count").textContent = profile?.coins ?? 0;
  $("#gem-count").textContent = profile?.gems ?? 0;
  $("#sidebar-avatar").innerHTML = profile?.avatar_url
    ? `<img src="${escapeHTML(profile.avatar_url)}" alt="" />`
    : escapeHTML((profile?.username || "??").slice(0, 2).toUpperCase());
  $("#sidebar-name").textContent = profile?.username || "Member";
  $("#sidebar-rank").innerHTML = rankLabel(profile?.rank || "Member");
  $("#server-online-count").textContent = `${presenceUsers.length} people around`;
}

function showView(view) {
  if (view === "staff" && !isStaff()) {
    toast("The staff room is only available to staff.");
    return;
  }
  activeView = view;
  clearInterval(tycoonRefreshTimer);
  $$(".nav-item").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  $("#top-context").textContent = ({
    chat: `# ${currentChannel}`,
    tycoon: "Tycoon",
    games: "Games",
    links: "Community links",
    suggestions: "Suggestions",
    updates: "Update board",
    leaderboard: "Leaderboard",
    applications: "Rank applications",
    shop: "The shop",
    staff: "Staff room",
  })[view] || "ChatPlace";
  $("#rightbar").classList.toggle("hidden", view !== "chat");
  if (view === "suggestions") void loadSuggestions();
  else if (view === "updates") void loadSiteUpdates();
  else if (view === "links") void loadCommunityLinks();
  else if (view === "staff" && staffTab === "Logs") {
    void loadModerationActions()
      .then(() => { if (activeView === "staff") renderView(); })
      .catch((error) => showError(error, "Could not load moderation history."));
  }
  renderView();
  if (view === "chat") scrollToLatest(false);
  if (view === "tycoon") {
    void loadTycoonStatus();
    tycoonRefreshTimer = setInterval(() => {
      if (tycoonStatus) updateTycoonClaimControl();
    }, 1000);
  }
}

function updateTycoonClaimControl() {
  if (activeView !== "tycoon" || tycoonTab !== "bosses") return;
  const button = $("[data-tycoon-action='collect']");
  if (!button || !tycoonStatus) return;
  const elapsedSeconds = Math.min(18000, Math.max(0, Math.floor((Date.now() - new Date(tycoonStatus.last_claim_at).getTime()) / 1000)));
  const claimAmount = elapsedSeconds * tycoonStatus.income_per_second;
  button.disabled = claimAmount < 10;
  button.textContent = claimAmount < 10
    ? `Collect in ${Math.max(0, 10 - elapsedSeconds)} sec`
    : `Collect ${claimAmount.toLocaleString()} coins`;
}

function renderView() {
  const pendingCount = applications.filter((application) => application.status === "Pending").length;
  $(".app-count").textContent = pendingCount;
  $(".app-count").style.display = pendingCount ? "inline-block" : "none";
  $(".staff-nav").classList.toggle("hidden", !isStaff());
  const root = $("#view-root");
  if (activeView === "chat") root.innerHTML = renderChat();
  else if (activeView === "tycoon") root.innerHTML = renderTycoon();
  else if (activeView === "games") root.innerHTML = renderGames();
  else if (activeView === "links") root.innerHTML = renderLinks();
  else if (activeView === "suggestions") root.innerHTML = renderSuggestions();
  else if (activeView === "updates") root.innerHTML = renderUpdates();
  else if (activeView === "leaderboard") root.innerHTML = renderLeaderboard();
  else if (activeView === "applications") root.innerHTML = renderApplications();
  else if (activeView === "shop") root.innerHTML = renderShop();
  else if (activeView === "staff") root.innerHTML = renderStaffPage();
  if (activeView === "chat") renderRightbar();
  bindViewEvents();
}

function renderChat() {
  const channelExists = channels.some((channel) => channel.slug === currentChannel);
  const query = $("#search-input").value.trim().toLowerCase();
  const visibleMessages = messages.filter((message) => !query || message.content.toLowerCase().includes(query) || message.author.username.toLowerCase().includes(query));
  return `<section class="chat-layout">
    <div class="chat-head"><div class="channel-title"><span class="hash-mark">#</span><div><h1>${escapeHTML(currentChannel)}</h1><p>${currentChannel === "general" ? "The place for everything and everyone." : `Welcome to ${escapeHTML(currentChannel)}.`}</p></div></div>
      <div class="chat-head-actions"><button data-chat-action="members">♙ ${presenceUsers.length} online</button><button data-chat-action="invite">＋ Invite</button></div>
    </div>
    <div class="message-area">
      <div class="messages" id="messages-list"><div class="date-divider">RECENT MESSAGES</div>
        ${visibleMessages.map(renderMessage).join("")}
        ${visibleMessages.length ? "" : `<div class="empty-state">${query ? "No messages match your search." : "It's quiet in here. Start the conversation."}</div>`}
      </div>
      <button class="jump-to-latest hidden" id="jump-to-latest" type="button">↓ Jump to latest</button>
    </div>
    <div class="composer-wrap"><form class="composer" id="message-form"><button type="button" class="attach-button" aria-label="Upload profile picture" title="Update profile picture" id="upload-avatar">＋</button>
      <textarea id="message-input" rows="1" maxlength="1000" placeholder="Message #${escapeHTML(currentChannel)}" aria-label="Write a message" ${!channelExists ? "disabled" : ""}></textarea>
      <button type="button" class="emoji-button" aria-label="Add a smile" id="emoji-button">☺</button><button class="send-button" aria-label="Send message" type="submit">↑</button>
    </form><div class="composer-hint"><span><b>Enter</b> to send · <b>/help</b> for commands</span><span>Messages earn chatpoints ✦</span></div></div>
  </section>`;
}

function renderMessage(message) {
  const user = message.author;
  const time = new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const formatted = escapeHTML(message.content).replace(/@([A-Za-z][\w ]{0,24})/g, '<span class="mention">@$1</span>');
  const ownedItems = memberInventories
    .filter((entry) => entry.user_id === user.id)
    .map((entry) => shopItems.find((item) => item.id === entry.item_id))
    .filter(Boolean);
  const colorItem = ownedItems.find((item) => item.effect_type === "color");
  const nameEffect = ownedItems.find((item) => item.effect_type === "effect");
  const nameEffectClass = ["stardust", "golden-hour", "fire", "glitch", "neon-pulse", "ice", "toxic", "electric", "shadow", "rainbow"]
    .includes(nameEffect?.id) ? nameEffect.id : "";
  const nameTags = ownedItems.filter((item) => item.effect_type === "tag" && item.category !== "Titles").slice(0, 3);
  const titleItem = ownedItems.find((item) => item.category === "Titles");
  const canDelete = message.author_id === profile.id
    || (isStaff() && rankLevel(profile.rank) > rankLevel(user.rank || "Member"));
  const deleteButton = canDelete
    ? `<button class="message-delete" data-delete-message="${message.id}" aria-label="Delete message" title="Delete message">Delete</button>`
    : "";
  return `<article class="message">${avatar(user)}<div class="message-main"><div class="message-meta"><button class="message-author ${nameEffectClass ? `name-effect ${nameEffectClass}` : ""}" data-profile-id="${escapeHTML(user.id)}" style="${colorItem ? `color:${escapeHTML(colorItem.effect_value)}` : ""}">${escapeHTML(user.username)}</button>${titleItem ? `<span class="shop-title">${escapeHTML(titleItem.name)}</span>` : ""}${nameTags.map((item) => `<span class="shop-tag">${escapeHTML(item.name)}</span>`).join("")}${user.rank !== "Member" ? rankLabel(user.rank) : ""}<time>${escapeHTML(time)}</time>${deleteButton}</div><div class="message-text">${formatted}</div></div></article>`;
}

async function loadMessages() {
  const { data, error } = await db.from("messages")
    .select("id,channel,author_id,content,created_at,profiles!messages_author_id_fkey(id,username,rank,avatar_url)")
    .eq("channel", currentChannel).order("created_at", { ascending: false }).limit(100);
  if (error) throw error;
  await loadInventoryForUsers(data.map((row) => row.author_id));
  messages = data.reverse().map((row) => ({ ...row, author: row.profiles || profiles.find((item) => item.id === row.author_id) || { id: row.author_id, username: "Member", rank: "Member" } }));
}

async function loadInventoryForUsers(userIds) {
  const missingIds = [...new Set(userIds)].filter((id) => !inventoryLoadedUserIds.has(id));
  if (!missingIds.length) return;
  const { data, error } = await db.from("inventory")
    .select("user_id,item_id,purchased_at")
    .in("user_id", missingIds)
    .order("purchased_at", { ascending: false });
  if (error) throw error;
  memberInventories.push(...data);
  missingIds.forEach((id) => inventoryLoadedUserIds.add(id));
}

function appendMessage(row) {
  if (messages.some((message) => message.id === row.id)) return false;
  const knownAuthor = row.profiles || profiles.find((person) => person.id === row.author_id);
  const author = knownAuthor
    || { id: row.author_id, username: "Member", rank: "Member" };
  messages = [...messages, { ...row, author }]
    .sort((left, right) => new Date(left.created_at) - new Date(right.created_at))
    .slice(-100);
  if (!knownAuthor && !profileLookupIds.has(row.author_id)) {
    profileLookupIds.add(row.author_id);
    void db.from("profiles")
      .select("id,username,avatar_url,rank,status,coins,gems,chatpoints")
      .eq("id", row.author_id)
      .single()
      .then(({ data, error }) => {
        if (error) throw error;
        profiles.push(data);
        const message = messages.find((entry) => entry.id === row.id);
        if (message) message.author = data;
        if (activeView === "chat") renderChatPreservingPosition();
      })
      .catch((error) => showError(error, "Could not load this message author."))
      .finally(() => profileLookupIds.delete(row.author_id));
  }
  if (!inventoryLoadedUserIds.has(author.id)) {
    void loadInventoryForUsers([author.id])
      .then(() => { if (activeView === "chat") renderChatPreservingPosition(); })
      .catch((error) => showError(error, "Could not load this member's shop items."));
  }
  return true;
}

function scrollToLatest(smooth = true) {
  const messageList = $("#messages-list");
  if (!messageList) return;
  if (smooth) messageList.scrollTo({ top: messageList.scrollHeight, behavior: "smooth" });
  else messageList.scrollTop = messageList.scrollHeight;
  updateJumpButton();
}

function updateJumpButton() {
  const messageList = $("#messages-list");
  const button = $("#jump-to-latest");
  if (!messageList || !button) return;
  const atBottom = messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 60;
  button.classList.toggle("hidden", atBottom);
}

function renderChatPreservingPosition() {
  const messageList = $("#messages-list");
  if (!messageList || activeView !== "chat") return renderView();
  const previousScrollTop = messageList.scrollTop;
  const wasNearBottom = messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 60;
  renderView();
  if (wasNearBottom) scrollToLatest(false);
  else {
    $("#messages-list").scrollTop = previousScrollTop;
    updateJumpButton();
  }
}

async function subscribeMessages() {
  if (messageSubscription) await db.removeChannel(messageSubscription);
  messageSubscription = db.channel(`messages:${currentChannel}`)
    .on("postgres_changes", {
      event: "INSERT", schema: "public", table: "messages", filter: `channel=eq.${currentChannel}`,
    }, (payload) => {
      const input = $("#message-input");
      const draft = input?.value || "";
      const hadFocus = document.activeElement === input;
      const messageList = $("#messages-list");
      const wasNearBottom = messageList && messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 60;
      const previousScrollTop = messageList?.scrollTop || 0;
      const added = appendMessage(payload.new);
      if (added && activeView === "chat") {
        renderView();
        const currentInput = $("#message-input");
        currentInput.value = draft;
        if (hadFocus) currentInput.focus();
        if (payload.new.author_id === profile.id || wasNearBottom) scrollToLatest(false);
        else {
          $("#messages-list").scrollTop = previousScrollTop;
          updateJumpButton();
        }
      }
    })
    .on("postgres_changes", {
      event: "DELETE", schema: "public", table: "messages",
    }, (payload) => {
      const remaining = messages.filter((message) => message.id !== payload.old.id);
      if (remaining.length !== messages.length) {
        messages = remaining;
        if (activeView === "chat") renderView();
      }
    })
    .on("postgres_changes", {
      event: "UPDATE", schema: "public", table: "profiles",
      filter: `id=eq.${profile.id}`,
    }, (payload) => {
      const updatedProfile = payload.new;
      const ownIndex = profiles.findIndex((person) => person.id === updatedProfile.id);
      if (ownIndex >= 0) profiles[ownIndex] = { ...profiles[ownIndex], ...updatedProfile };
      if (updatedProfile.id === profile.id) profile = { ...profile, ...updatedProfile };
      if (updatedProfile.status !== "active") profiles = profiles.filter((person) => person.id !== updatedProfile.id || person.id === profile.id);
      if (updatedProfile.id === profile.id) updateWallet();
      if (updatedProfile.id === profile.id && profile.status !== "active") {
        void closeRealtime();
        $("#app-shell").classList.add("hidden");
        $("#auth-gate").classList.remove("hidden");
        $("#auth-content").innerHTML = `<div class="page-eyebrow">Account unavailable</div><h1 class="page-title">You can't join ChatPlace right now</h1><p class="page-description">Your account is ${escapeHTML(profile.status)}. Contact a community administrator if you believe this is a mistake.</p><button class="secondary-button auth-signout" id="blocked-signout">Sign out</button>`;
        $("#blocked-signout").addEventListener("click", logout);
        return;
      }
      if (updatedProfile.id === profile.id) {
        if (activeView === "staff" && !isStaff()) activeView = "chat";
        $(".staff-nav").classList.toggle("hidden", !isStaff());
      }
      if (activeView === "chat") renderRightbar();
      else if (activeView === "staff" || activeView === "leaderboard") renderView();
    })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("Chat connection interrupted. Trying to reconnect…");
    });
  try {
    await loadMessages();
  } catch (error) {
    showError(error, "Could not load chat messages.");
  }
}

async function subscribePresence() {
  if (presenceSubscription) await db.removeChannel(presenceSubscription);
  presenceSubscription = db.channel("chatplace-online", { config: { presence: { key: profile.id } } })
    .on("presence", { event: "sync" }, () => {
      const state = presenceSubscription.presenceState();
      const unique = new Map();
      Object.values(state).flat().forEach((person) => unique.set(person.user_id, person));
      presenceUsers = [...unique.values()];
      updateWallet();
      if (activeView === "chat") {
        renderRightbar();
        const memberButton = $("[data-chat-action='members']");
        if (memberButton) memberButton.textContent = `♙ ${presenceUsers.length} online`;
      }
    })
    .subscribe(async (status) => {
      if (status === "SUBSCRIBED") {
        const { error } = await presenceSubscription.track({
          user_id: profile.id, username: profile.username, rank: profile.rank, avatar_url: profile.avatar_url,
        });
        if (error) showError(error, "Could not update online status.");
      } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        toast("Could not update your online status.");
      }
    });
}

function renderRightbar() {
  const online = presenceUsers.slice(0, 7);
  const leaders = [...profiles].filter((person) => person.status === "active").sort((a, b) => b.chatpoints - a.chatpoints).slice(0, 5);
  $("#rightbar").innerHTML = `<section class="right-section"><div class="right-heading"><h3>Here right now</h3><span class="online-count"><i class="online-dot"></i>${presenceUsers.length} online</span></div>
    ${online.length ? online.map((person) => `<div class="online-person">${avatar(person)}<div class="person-info"><strong>${escapeHTML(person.username)}</strong><small>${person.user_id === profile.id ? "You're here" : "Hanging out"}</small></div><span class="person-status">●</span></div>`).join("") : '<p class="empty-side">You are the first one here. Say hi!</p>'}</section>
    <div class="right-divider"></div>
    <section class="right-section"><div class="right-heading"><h3>Community stars</h3><button data-open-view="leaderboard">See all →</button></div>
    ${leaders.map((person, index) => `<div class="leader-row"><span class="leader-rank">${String(index + 1).padStart(2, "0")}</span>${avatar(person)}<div class="leader-details"><strong>${escapeHTML(person.username)}</strong><small>${person.chatpoints.toLocaleString()} chatpoints</small></div><span class="leader-score">✦</span></div>`).join("")}</section>
    <div class="welcome-card"><span class="welcome-icon">✦</span><strong>Good vibes live here.</strong><p>Be kind, be curious, and give everyone room to be themselves. Welcome to ChatPlace.</p></div>`;
}

function renderLeaderboard() {
  const scoreKey = leaderboardMetric === "cash" ? "coins" : "chatpoints";
  const scoreLabel = leaderboardMetric === "cash" ? "CASH" : "CHATPOINTS";
  const scoreIcon = leaderboardMetric === "cash" ? "●" : "✦";
  const people = profiles.filter((person) => person.status === "active")
    .filter((person) => leaderboardFilter === "All members" || (leaderboardFilter === "Staff" ? rankLevel(person.rank) >= rankLevel("Moderator") : person.rank === "VIP"))
    .sort((a, b) => b[scoreKey] - a[scoreKey]);
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">A little friendly competition</div><h1 class="page-title">${leaderboardMetric === "cash" ? "Cash leaderboard" : "Community leaderboard"}</h1><p class="page-description">${leaderboardMetric === "cash" ? "See who has earned the most coins." : "The people making ChatPlace feel like home. Earn chatpoints by joining the conversation."}</p></div><button class="secondary-button" data-open-view="chat">← Back to chat</button></div>
    <div class="filter-row">${["All members", "Staff", "VIP"].map((filter) => `<button class="filter-chip ${leaderboardFilter === filter ? "active" : ""}" data-leader-filter="${filter}">${filter}</button>`).join("")}</div>
    <div class="filter-row">${[["chatpoints", "Chatpoints"], ["cash", "Cash"]].map(([metric, label]) => `<button class="filter-chip ${leaderboardMetric === metric ? "active" : ""}" data-leader-metric="${metric}">${label}</button>`).join("")}</div>
    <div class="leaderboard-card"><div class="leaderboard-head"><span>RANK</span><span>MEMBER</span><span>COMMUNITY RANK</span><span>${scoreLabel}</span></div>
    ${people.map((person, index) => `<div class="leaderboard-item ${person.id === profile.id ? "current-user" : ""}"><span class="table-rank">${String(index + 1).padStart(2, "0")}</span><div class="leader-person">${avatar(person)}<strong>${escapeHTML(person.username)}${person.id === profile.id ? " (you)" : ""}</strong></div><span>${rankLabel(person.rank)}</span><strong class="leader-points">${scoreIcon} ${person[scoreKey].toLocaleString()}</strong></div>`).join("")}
    ${people.length ? "" : '<div class="empty-state">No members in this group yet.</div>'}</div></section>`;
}

function renderApplications() {
  const ownApplication = applications.some((application) => application.applicant_id === profile.id && application.status === "Pending");
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Grow with us</div><h1 class="page-title">Rank applications</h1><p class="page-description">Want to help make this community even better? Tell us what you'd bring to the team.</p></div><button class="primary-button" data-action="apply" ${ownApplication ? "disabled" : ""}>${ownApplication ? "Application pending" : "＋ Apply for a rank"}</button></div>
    <div class="application-intro"><div class="application-tip"><strong>How rank applications work</strong>Share what motivates you, what you'd contribute, and how you see yourself helping the community. Manager rank and above review applications.</div><div class="application-tip"><strong>Ranks to grow into</strong>Homie · Right Hand Man · GF · VIP · Moderator · Manager · Co-Founder<br>Rank changes only happen after an approved application.</div></div>
    <div class="application-list">${applications.length ? applications.map(renderApplication).join("") : '<div class="empty-state">No applications yet. Ready to take the first step?</div>'}</div></section>`;
}

function renderSuggestions() {
  if (!suggestionsLoaded) {
    return `<section class="page-wrap"><div class="page-eyebrow">Help shape ChatPlace</div><h1 class="page-title">Suggestion board</h1><p class="page-description">Share ideas for making the community better. Managers can review suggestions and update their status.</p><div class="empty-state">${suggestionsLoading ? "Loading suggestions…" : "Suggestions couldn't load. Try opening this page again."}</div></section>`;
  }
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Help shape ChatPlace</div><h1 class="page-title">Suggestion board</h1><p class="page-description">Share ideas for making the community better. Managers can review suggestions and update their status.</p></div><button class="primary-button" data-open-suggestion>＋ Suggest an idea</button></div>
    <div class="board-list">${suggestions.length ? suggestions.map((suggestion) => {
      const author = profiles.find((person) => person.id === suggestion.author_id) || { username: "Member", rank: "Member" };
      const canReview = canApprove() && suggestion.author_id !== profile.id && !["Completed", "Declined"].includes(suggestion.status);
      const options = ["Reviewing", "Planned", "Completed", "Declined"].map((status) => `<option value="${status}" ${status === suggestion.status ? "selected" : ""}>${status}</option>`).join("");
      return `<article class="board-card"><div class="board-card-head">${avatar(author)}<div class="board-author"><strong>${escapeHTML(author.username)}</strong><small>${escapeHTML(new Date(suggestion.created_at).toLocaleString())}</small></div><span class="board-status ${rankClass(suggestion.status)}">${escapeHTML(suggestion.status)}</span></div><h2>${escapeHTML(suggestion.title)}</h2><p class="board-body">${escapeHTML(suggestion.body)}</p>${canReview ? `<div class="board-review"><select id="suggestion-status-${suggestion.id}" aria-label="Suggestion status">${options}</select><button class="secondary-button" data-review-suggestion="${suggestion.id}">Save status</button></div>` : ""}</article>`;
    }).join("") : '<div class="empty-state">No suggestions yet. Add the first idea!</div>'}</div></section>`;
}

function renderUpdates() {
  if (!updatesLoaded) {
    return `<section class="page-wrap"><div class="page-eyebrow">What’s new</div><h1 class="page-title">ChatPlace updates</h1><p class="page-description">News about changes and new features.</p><div class="empty-state">${updatesLoading ? "Loading updates…" : "Updates couldn't load. Try opening this page again."}</div></section>`;
  }
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">What’s new</div><h1 class="page-title">ChatPlace updates</h1><p class="page-description">News about changes and new features.</p></div>${canApprove() ? '<button class="primary-button" data-publish-update>＋ Post an update</button>' : ""}</div>
    <div class="board-list">${siteUpdates.length ? siteUpdates.map((update) => {
      const author = profiles.find((person) => person.id === update.author_id) || { username: "ChatPlace Staff", rank: "Manager" };
      return `<article class="board-card update-card"><div class="board-card-head">${avatar(author)}<div class="board-author"><strong>${escapeHTML(author.username)}</strong><small>${escapeHTML(new Date(update.created_at).toLocaleString())}</small></div><span class="update-badge">UPDATE</span></div><h2>${escapeHTML(update.title)}</h2><p class="board-body">${escapeHTML(update.body)}</p></article>`;
    }).join("") : '<div class="empty-state">No updates have been posted yet.</div>'}</div></section>`;
}

async function loadSuggestions() {
  suggestionsLoading = true;
  const { data, error } = await db.from("suggestions")
    .select("id,author_id,title,body,status,created_at")
    .order("created_at", { ascending: false }).limit(100);
  suggestionsLoading = false;
  if (error) {
    showError(error, "Could not load suggestions. The suggestions database setup may not be installed yet.");
    if (activeView === "suggestions") renderView();
    return;
  }
  suggestions = data;
  suggestionsLoaded = true;
  if (activeView === "suggestions") renderView();
}

async function loadSiteUpdates() {
  updatesLoading = true;
  const { data, error } = await db.from("site_updates")
    .select("id,author_id,title,body,created_at")
    .order("created_at", { ascending: false }).limit(100);
  updatesLoading = false;
  if (error) {
    showError(error, "Could not load updates. The updates database setup may not be installed yet.");
    if (activeView === "updates") renderView();
    return;
  }
  siteUpdates = data;
  updatesLoaded = true;
  if (activeView === "updates") renderView();
}

function openSuggestionForm() {
  const modal = showModal("Suggest an idea", `<form id="suggestion-form"><div class="form-field"><label for="suggestion-title">Idea title</label><input id="suggestion-title" maxlength="80" minlength="3" required placeholder="A short name for your idea" /></div><div class="form-field"><label for="suggestion-body">What should we add or change?</label><textarea id="suggestion-body" maxlength="1200" minlength="10" required placeholder="Explain your suggestion..."></textarea></div><div class="modal-footer"><button type="button" class="secondary-button modal-cancel">Cancel</button><button type="submit" class="primary-button">Send suggestion</button></div></form>`);
  $(".modal-cancel", modal).addEventListener("click", () => modal.close());
  $("#suggestion-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = $("#suggestion-title", modal).value.trim();
    const body = $("#suggestion-body", modal).value.trim();
    if (title.length < 3 || body.length < 10) return toast("Add a short title and at least 10 characters of detail.");
    const { error } = await db.rpc("submit_suggestion", { suggestion_title: title, suggestion_body: body });
    if (error) return showError(error, "Could not send your suggestion.");
    modal.close();
    try { await loadSuggestions(); toast("Your suggestion was sent."); }
    catch (refreshError) { showError(refreshError, "Suggestion sent, but the board could not refresh."); }
  });
}

async function reviewSuggestion(id) {
  if (!canApprove()) return toast("Only Managers and above can review suggestions.");
  const nextStatus = $(`#suggestion-status-${id}`)?.value;
  if (!nextStatus) return toast("Choose a status first.");
  const { error } = await db.rpc("review_suggestion", { suggestion_id: id, next_status: nextStatus });
  if (error) return showError(error, "Could not update this suggestion.");
  try { await loadSuggestions(); toast("Suggestion status updated."); }
  catch (refreshError) { showError(refreshError, "Status updated, but the board could not refresh."); }
}

function openUpdateForm() {
  if (!canApprove()) return toast("Only Managers and above can post updates.");
  const modal = showModal("Post a ChatPlace update", `<form id="site-update-form"><div class="form-field"><label for="site-update-title">Update title</label><input id="site-update-title" maxlength="100" minlength="3" required placeholder="What changed?" /></div><div class="form-field"><label for="site-update-body">Update details</label><textarea id="site-update-body" maxlength="2000" minlength="10" required placeholder="Tell everyone about the change..."></textarea></div><div class="modal-footer"><button type="button" class="secondary-button modal-cancel">Cancel</button><button type="submit" class="primary-button">Publish update</button></div></form>`);
  $(".modal-cancel", modal).addEventListener("click", () => modal.close());
  $("#site-update-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const title = $("#site-update-title", modal).value.trim();
    const body = $("#site-update-body", modal).value.trim();
    if (title.length < 3 || body.length < 10) return toast("Add a short title and at least 10 characters of detail.");
    const { error } = await db.rpc("publish_site_update", { update_title: title, update_body: body });
    if (error) return showError(error, "Could not publish the update.");
    modal.close();
    try { await loadSiteUpdates(); toast("Update published."); }
    catch (refreshError) { showError(refreshError, "Update published, but the board could not refresh."); }
  });
}

function renderApplication(application) {
  const applicant = profiles.find((person) => person.id === application.applicant_id) || { username: "Member", rank: "Member" };
  const reviewerActions = application.status === "Pending" && canApprove() && application.applicant_id !== profile.id
    ? `<div class="application-actions"><button class="primary-button" data-approve="${application.id}">Approve ${escapeHTML(application.desired_rank)}</button><button class="reject-button" data-reject="${application.id}">Decline</button></div>`
    : "";
  return `<article class="application-card"><div class="application-card-head">${avatar(applicant)}<div class="application-person"><strong>${escapeHTML(applicant.username)} · ${escapeHTML(application.desired_rank)}</strong><small>Applied ${escapeHTML(new Date(application.created_at).toLocaleDateString())}</small></div><span class="application-status ${application.status === "Pending" ? "pending" : ""}">${escapeHTML(application.status)}</span></div><p class="application-answer">${escapeHTML(application.answer)}</p>${reviewerActions}</article>`;
}

function renderShop() {
  const items = shopItems.filter((item) => selectedShopCategory === "All" || item.category === selectedShopCategory);
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Make it yours</div><h1 class="page-title">The community shop</h1><p class="page-description">Little ways to show off a bit of your personality. Your newest name color and effect are equipped automatically. Earn chatpoints just by being part of the conversation.</p></div><div class="shop-balances"><span class="balance-chip">● ${profile.coins}</span><span class="balance-chip">◆ ${profile.gems}</span><span class="balance-chip">✦ ${profile.chatpoints}</span></div></div>
    <div class="shop-tabs">${SHOP_CATEGORIES.map((category) => `<button class="filter-chip ${selectedShopCategory === category ? "active" : ""}" data-shop-category="${category}">${category}</button>`).join("")}</div>
    <div class="shop-grid">${items.map((item) => {
      const owned = inventory.includes(item.id);
      const currency = item.currency === "gems" ? "◆" : item.currency === "chatpoints" ? "✦" : "●";
      return `<article class="shop-item"><div class="item-art ${item.category === "Tags" ? "tag-art" : item.category === "Name effects" ? "effect-art" : ""}">${escapeHTML(item.icon)}</div><h3>${escapeHTML(item.name)}</h3><p>${escapeHTML(item.description)}</p><div class="item-buy"><span class="item-price ${item.currency === "gems" ? "gems" : ""}">${currency} ${item.price}</span><button class="buy-button ${owned ? "owned" : ""}" data-buy="${escapeHTML(item.id)}" ${owned ? "disabled" : ""}>${owned ? "Owned" : "Get item"}</button></div></article>`;
    }).join("")}</div></section>`;
}

function renderTycoon() {
  if (!tycoonStatus || tycoonStatus.level === undefined || tycoonStatus.luck_level === undefined) {
    const setupMessage = tycoonLoading
      ? "Loading your Tycoon…"
      : "Run the games-links-tycoon.sql database update to unlock the 40-tier boss path and new upgrades.";
    return `<section class="page-wrap"><div class="page-eyebrow">Build your little empire</div><h1 class="page-title">ChatPlace Tycoon</h1><p class="page-description">Grow your business, build your level, and take on bosses.</p><div class="empty-state">${setupMessage}</div></section>`;
  }
  const elapsedSeconds = Math.min(18000, Math.max(0, Math.floor((Date.now() - new Date(tycoonStatus.last_claim_at).getTime()) / 1000)));
  const claimAmount = elapsedSeconds * tycoonStatus.income_per_second;
  const xpToNext = tycoonStatus.xp_to_next_level;
  const xpProgress = xpToNext ? Math.min(100, (tycoonStatus.experience / xpToNext) * 100) : 100;
  const bossReadyAt = tycoonStatus.boss_ready_at ? new Date(tycoonStatus.boss_ready_at) : null;
  const bossCooldown = bossReadyAt && bossReadyAt > new Date()
    ? `Ready in ${Math.ceil((bossReadyAt - new Date()) / 60000)} min`
    : "Ready to fight";
  const upgrades = [
    { key: "income", level: tycoonStatus.upgrade_level, cost: tycoonStatus.upgrade_cost, max: 20, icon: "🏪", title: "Business income", text: `Earn ${tycoonStatus.income_per_second} coins per second. Next level increases income by 1 coin each second.`, action: "upgrade" },
    { key: "damage", level: tycoonStatus.damage_level, cost: tycoonStatus.damage_upgrade_cost, max: 20, icon: "⚔️", title: "Boss damage", text: `Deal ${tycoonStatus.damage} damage per fight. Each upgrade improves your chance to defeat a boss.`, action: "damage" },
    { key: "luck", level: tycoonStatus.luck_level, cost: tycoonStatus.luck_upgrade_cost, max: 20, icon: "🍀", title: "Lucky charm", text: `Add ${tycoonStatus.luck_bonus}% to your boss win chance.`, action: "luck" },
    { key: "reward", level: tycoonStatus.reward_level, cost: tycoonStatus.reward_upgrade_cost, max: 20, icon: "💰", title: "Bounty boost", text: `Increase boss coin rewards by ${tycoonStatus.reward_bonus}%.`, action: "reward" },
  ];
  const businesses = tycoonStatus.businesses || [];
  const businessCatalog = businesses.length
    ? `<div class="business-grid">${businesses.map((business) => `<article class="business-tile"><span class="business-icon">${escapeHTML(business.icon)}</span><div class="business-details"><strong>${escapeHTML(business.name)}</strong><small>${business.income_per_second.toLocaleString()} coins / sec · Owned: ${business.owned}</small></div><button class="business-buy" data-business-buy="${escapeHTML(business.id)}" ${business.owned >= 100 || profile.coins < business.next_cost ? "disabled" : ""}>${business.owned >= 100 ? "Maxed" : `● ${business.next_cost.toLocaleString()}`}</button></article>`).join("")}</div>`
    : '<div class="empty-state">Run community-interactions.sql to unlock the 50 businesses.</div>';
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Build your little empire</div><h1 class="page-title">ChatPlace Tycoon</h1><p class="page-description">Earn coins every second, level up, upgrade your damage, and challenge bosses.</p></div><div class="shop-balances"><span class="balance-chip">● ${profile.coins} coins</span></div></div>
    <article class="tycoon-level-card"><div><span class="level-pill">LEVEL ${tycoonStatus.level}</span><span class="title-pill">${escapeHTML(tycoonStatus.title)}</span><strong class="tycoon-xp-label">${tycoonStatus.level >= 100 ? "Max level" : `${tycoonStatus.experience} / ${xpToNext} XP`}</strong></div><div class="xp-track"><span style="width:${xpProgress}%"></span></div></article>
    <div class="tycoon-tabs"><button class="filter-chip ${tycoonTab === "bosses" ? "active" : ""}" data-tycoon-tab="bosses">Bosses · 40 tiers</button><button class="filter-chip ${tycoonTab === "upgrades" ? "active" : ""}" data-tycoon-tab="upgrades">Upgrades</button></div>
    ${tycoonTab === "bosses" ? `<div class="boss-overview"><div><span class="page-eyebrow">CURRENT CHALLENGE</span><strong>Tier ${tycoonStatus.boss_level} of 40</strong><small>${tycoonStatus.boss_wins} victories · next tier every 3 victories</small></div><div class="boss-tier-track">${Array.from({ length: 40 }, (_, index) => `<span class="${index + 1 < tycoonStatus.boss_level ? "cleared" : index + 1 === tycoonStatus.boss_level ? "current" : ""}" title="Tier ${index + 1}"></span>`).join("")}</div></div>
      <div class="tycoon-grid boss-grid">
        <article class="tycoon-card business-card"><div class="tycoon-art">🏪</div><div class="page-eyebrow">PASSIVE INCOME</div><h2>Corner Shop</h2><p>Earn ${tycoonStatus.income_per_second} coins per second. Income banks for up to 5 hours.</p><button class="primary-button" data-tycoon-action="collect" ${claimAmount < 10 ? "disabled" : ""}>${claimAmount < 10 ? `Collect in ${Math.max(0, 10 - elapsedSeconds)} sec` : `Collect ${claimAmount.toLocaleString()} coins`}</button></article>
        <article class="tycoon-card boss-card"><div class="tycoon-art">🐉</div><div class="page-eyebrow">BOSS TIER ${tycoonStatus.boss_level} / 40</div><h2>${escapeHTML(tycoonStatus.boss_name)}</h2><p>Your damage: ${tycoonStatus.damage} · Boss health: ${tycoonStatus.boss_health}. Win ● ${tycoonStatus.boss_reward.toLocaleString()}. ${bossCooldown}.</p><button class="danger-button" data-tycoon-action="boss" ${bossCooldown !== "Ready to fight" ? "disabled" : ""}>Challenge boss</button><small class="boss-wins">${tycoonStatus.boss_wins} boss wins · ${tycoonStatus.boss_level >= 40 ? "Final tier reached!" : `${40 - tycoonStatus.boss_level} tiers remain`}</small></article>
      </div>
      <div class="application-tip tycoon-tip"><strong>Boss path</strong>Defeat bosses to earn coins and XP. Every three victories unlocks the next tier, up to 40. Prepare with upgrades before each fight.</div>
    ` : `<div class="tycoon-grid upgrade-grid">${upgrades.map((upgrade) => `<article class="tycoon-card upgrade-card"><div class="tycoon-art">${upgrade.icon}</div><div class="page-eyebrow">LEVEL ${upgrade.level} / ${upgrade.max}</div><h2>${upgrade.title}</h2><p>${upgrade.text}</p><button class="secondary-button" data-tycoon-action="${upgrade.action}" ${upgrade.level >= upgrade.max || profile.coins < upgrade.cost ? "disabled" : ""}>${upgrade.level >= upgrade.max ? "Max level" : `Upgrade · ● ${upgrade.cost.toLocaleString()}`}</button></article>`).join("")}</div>
      <section class="business-catalog"><div class="page-heading-row"><div><div class="page-eyebrow">BUILD YOUR EMPIRE</div><h2>50 Money Makers</h2><p class="page-description">Buy businesses with coins. Each one adds passive coins per second.</p></div></div>${businessCatalog}</section>
      <section class="mining-coming-soon"><div class="mining-icon">⛏</div><div><span class="page-eyebrow">COMING SOON</span><h2>Mining</h2><p>Dig for rare finds, discover new materials, and power up your Tycoon empire.</p></div><span class="coming-soon-pill">IN DEVELOPMENT</span></section>
    `}
    <div class="application-tip tycoon-tip"><strong>Level up and show off</strong>Earn XP from your business and boss fights. Unlock titles like Shop Owner, Tycoon, Boss Breaker, and Coin Legend.</div>
    </section>`;
}

function renderGames() {
  if (activeGame !== "solitaire") {
    return `<section class="page-wrap"><div class="page-eyebrow">Take a break</div><h1 class="page-title">Games</h1><p class="page-description">Play a quick game while you hang out in ChatPlace.</p>
      <div class="game-catalog"><button class="game-tile" data-game="solitaire"><span class="game-tile-art">🂡</span><strong>Solitaire</strong><small>Classic Klondike · draw one</small><span class="primary-button">Play now</span></button><article class="game-tile game-coming"><span class="game-tile-art">🎲</span><strong>More games</strong><small>More community games are on the way.</small><span class="coming-soon-pill">COMING SOON</span></article></div></section>`;
  }
  if (!solitaireGame?.started) startSolitaire();
  return renderSolitaire();
}

function renderSolitaireCard(card, source, index, selected = false, pileIndex = "") {
  if (source === "foundation") return `<span class="solitaire-card ${card.suit === "♥" || card.suit === "♦" ? "red-card" : ""}">${card.rank}${card.suit}</span>`;
  if (!card.faceUp) return `<button class="solitaire-card card-back" data-solitaire-card="${source}" data-index="${index}" data-pile="${pileIndex}" aria-label="Face-down card">✦</button>`;
  return `<button class="solitaire-card ${selected ? "selected" : ""} ${card.suit === "♥" || card.suit === "♦" ? "red-card" : ""}" data-solitaire-card="${source}" data-index="${index}" data-pile="${pileIndex}" aria-label="${cardLabel(card)}">${card.rank}${card.suit}</button>`;
}

function cardLabel(card) {
  return `${card.rank} of ${({ "♠": "spades", "♥": "hearts", "♦": "diamonds", "♣": "clubs" })[card.suit]}`;
}

function renderSolitaire() {
  const game = solitaireGame;
  const wasteTop = game.waste.at(-1);
  const foundationMarkup = game.foundations.map((pile, index) => {
    const top = pile.at(-1);
    return `<button type="button" class="solitaire-slot foundation-slot" data-solitaire-target="foundation" data-pile="${index}" aria-label="Foundation ${index + 1}">${top ? renderSolitaireCard(top, "foundation", index) : "A"}</button>`;
  }).join("");
  const tableauMarkup = game.tableau.map((pile, pileIndex) => {
    const cards = pile.map((card, index) => `<div class="tableau-card ${card.faceUp ? "face-up" : "face-down"}" style="--card-offset:${index}">${renderSolitaireCard(card, "tableau", index, solitaireSelection?.source === "tableau" && solitaireSelection.pile === pileIndex && index >= solitaireSelection.index, pileIndex)}</div>`).join("");
    return `<div class="solitaire-pile" data-solitaire-target="tableau" data-pile="${pileIndex}" aria-label="Tableau pile ${pileIndex + 1}">${cards || '<span class="empty-pile">K</span>'}</div>`;
  }).join("");
  return `<section class="page-wrap solitaire-page"><div class="page-heading-row"><div><div class="page-eyebrow">Games · Klondike</div><h1 class="page-title">Solitaire</h1><p class="page-description">Build each suit from Ace to King. Move cards by selecting one, then selecting its destination.</p></div><div class="solitaire-actions"><button class="secondary-button" data-solitaire-action="restart">New game</button><button class="secondary-button" data-game="catalog">All games</button></div></div>
    ${game.won ? '<div class="application-tip"><strong>You cleared the board!</strong>Congratulations—every card is home.</div>' : ""}
    <div class="solitaire-board">
      <div class="solitaire-top-row"><button class="solitaire-slot stock-slot" data-solitaire-action="stock" aria-label="Draw or recycle stock">${game.stock.length ? "✦" : "↻"}<small>${game.stock.length}</small></button><div class="solitaire-slot waste-slot">${wasteTop ? renderSolitaireCard(wasteTop, "waste", 0, solitaireSelection?.source === "waste") : "Waste"}</div><div class="solitaire-spacer"></div>${foundationMarkup}</div>
      <div class="solitaire-tableau">${tableauMarkup}</div>
    </div><p class="solitaire-help">Tip: alternate red and black cards in descending order. Only Kings can fill empty columns.</p></section>`;
}

function startSolitaire() {
  const suits = ["♠", "♥", "♦", "♣"];
  const ranks = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  const deck = suits.flatMap((suit) => ranks.map((rank) => ({ suit, rank, faceUp: false })));
  for (let i = deck.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [deck[i], deck[j]] = [deck[j], deck[i]];
  }
  const tableau = Array.from({ length: 7 }, (_, index) => deck.splice(0, index + 1));
  tableau.forEach((pile) => { pile.at(-1).faceUp = true; });
  solitaireGame = { stock: deck, waste: [], foundations: [[], [], [], []], tableau, started: true, won: false };
  solitaireSelection = null;
}

function playSolitaireAction(action) {
  if (action === "restart") {
    startSolitaire();
    renderView();
  } else if (action === "stock") {
    if (solitaireGame.stock.length) {
      const card = solitaireGame.stock.pop();
      card.faceUp = true;
      solitaireGame.waste.push(card);
    } else if (solitaireGame.waste.length) {
      solitaireGame.stock = solitaireGame.waste.reverse().map((card) => ({ ...card, faceUp: false }));
      solitaireGame.waste = [];
    }
    solitaireSelection = null;
    renderView();
  }
}

function selectSolitaireCard(source, index, pileIndex) {
  if (source === "foundation") return;
  const isSameSourcePile = solitaireSelection?.source === source
    && (source === "waste" || solitaireSelection.pile === pileIndex);
  if (solitaireSelection && !isSameSourcePile) {
    if (moveSolitaireSelection(source, pileIndex, index)) {
      renderView();
      return;
    }
  }
  if (source === "waste") {
    if (solitaireGame.waste.length) solitaireSelection = { source, index: 0 };
  } else {
    const pile = solitaireGame.tableau[pileIndex];
    if (!pile) return;
    const card = pile[index];
    if (!card?.faceUp) {
      if (index === pile.length - 1) {
        card.faceUp = true;
        solitaireSelection = null;
        renderView();
      }
      return;
    }
    solitaireSelection = { source, pile: pileIndex, index };
  }
  renderView();
}

function selectedSolitaireCards() {
  if (!solitaireSelection) return [];
  if (solitaireSelection.source === "waste") return [solitaireGame.waste.at(-1)].filter(Boolean);
  return solitaireGame.tableau[solitaireSelection.pile].slice(solitaireSelection.index);
}

function moveSolitaireSelection(destination, pileIndex, targetIndex = null) {
  const selected = selectedSolitaireCards();
  if (!selected.length) return false;
  const movingCard = selected[0];
  if (destination === "foundation") {
    if (selected.length !== 1) return false;
    const foundation = solitaireGame.foundations[pileIndex];
    const top = foundation.at(-1);
    if (top ? top.suit !== movingCard.suit || solitaireRank(movingCard) !== solitaireRank(top) + 1 : movingCard.rank !== "A") return false;
    foundation.push(takeSolitaireSelection()[0]);
  } else if (destination === "tableau") {
    const targetPile = solitaireGame.tableau[pileIndex];
    if (targetIndex !== null && targetIndex !== targetPile.length - 1) return false;
    const target = targetIndex === null ? targetPile.at(-1) : targetPile[targetIndex];
    if (target && !target.faceUp) return false;
    if (target ? !canStackOn(movingCard, target) : movingCard.rank !== "K") return false;
    targetPile.push(...takeSolitaireSelection());
  } else return false;
  const won = solitaireGame.foundations.every((pile) => pile.length === 13);
  solitaireGame.won = won;
  solitaireSelection = null;
  return true;
}

function takeSolitaireSelection() {
  if (solitaireSelection.source === "waste") return [solitaireGame.waste.pop()];
  const sourcePile = solitaireGame.tableau[solitaireSelection.pile];
  const cards = sourcePile.splice(solitaireSelection.index);
  if (sourcePile.length) sourcePile.at(-1).faceUp = true;
  return cards;
}

function canStackOn(card, target) {
  const cardIsRed = card.suit === "♥" || card.suit === "♦";
  const targetIsRed = target.suit === "♥" || target.suit === "♦";
  return cardIsRed !== targetIsRed && solitaireRank(card) === solitaireRank(target) - 1;
}

function solitaireRank(card) {
  return ({ A: 1, J: 11, Q: 12, K: 13 })[card.rank] || Number(card.rank);
}

function renderLinks() {
  if (!linksLoaded) {
    return `<section class="page-wrap"><div class="page-eyebrow">Share your finds</div><h1 class="page-title">Game & website links</h1><p class="page-description">A place to recommend fun games and useful websites to the community.</p><div class="empty-state">${linksLoading ? "Loading links…" : "Links couldn't load. Try opening this page again."}</div></section>`;
  }
  const visibleLinks = [...communityLinks].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Share your finds</div><h1 class="page-title">Game & website links</h1><p class="page-description">Recommend a game or website. Links are reviewed by staff before everyone can see them.</p></div><button class="primary-button" data-link-submit>＋ Suggest a link</button></div>
    <div class="link-grid">${visibleLinks.length ? visibleLinks.map((link) => {
      const author = profiles.find((person) => person.id === link.author_id)?.username || "Community member";
      const reviewControl = canApprove() && link.status === "Pending"
        ? `<div class="application-actions"><button class="primary-button" data-link-review="${link.id}" data-decision="Approved">Approve</button><button class="reject-button" data-link-review="${link.id}" data-decision="Declined">Decline</button></div>`
        : "";
      return `<article class="community-link-card"><span class="application-status ${link.status === "Pending" ? "pending" : ""}">${escapeHTML(link.status)}</span><h2>${escapeHTML(link.title)}</h2><p>${escapeHTML(link.description)}</p><small>Suggested by ${escapeHTML(author)}</small>${link.status === "Approved" ? `<a class="primary-button link-open" href="${escapeHTML(link.url)}" target="_blank" rel="noopener noreferrer">Open website ↗</a>` : ""}${reviewControl}</article>`;
    }).join("") : '<div class="empty-state">No links yet. Share a good one with the community!</div>'}</div></section>`;
}

async function loadCommunityLinks() {
  linksLoading = true;
  linksLoaded = false;
  renderView();
  const { data, error } = await db.from("community_links")
    .select("id,author_id,title,url,description,status,created_at")
    .order("created_at", { ascending: false });
  linksLoading = false;
  if (error) {
    showError(error, "Could not load community links. Run the games and links database update.");
    if (activeView === "links") renderView();
    return;
  }
  communityLinks = data;
  linksLoaded = true;
  if (activeView === "links") renderView();
}

function openLinkForm() {
  const modal = showModal("Suggest a game or website", `<p class="page-description">Use a public HTTPS link. Staff review suggestions before they appear to everyone.</p>
    <form id="community-link-form"><div class="form-field"><label for="community-link-title">Name</label><input id="community-link-title" maxlength="60" required placeholder="What is it called?" /></div>
    <div class="form-field"><label for="community-link-url">Website link</label><input id="community-link-url" type="url" maxlength="500" required placeholder="https://example.com" /></div>
    <div class="form-field"><label for="community-link-description">Why do you recommend it?</label><textarea id="community-link-description" maxlength="300" required placeholder="A short description for the community"></textarea></div>
    <div class="modal-footer"><button type="button" class="secondary-button modal-cancel">Cancel</button><button class="primary-button" type="submit">Send for review</button></div></form>`);
  $(".modal-cancel", modal).addEventListener("click", () => modal.close());
  $("#community-link-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const url = $("#community-link-url", modal).value.trim();
    try {
      const parsed = new URL(url);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password) throw new Error("Use a regular HTTPS website link.");
    } catch (error) {
      return toast(error.message || "Enter a valid HTTPS link.");
    }
    const { error } = await db.rpc("submit_community_link", {
      link_title: $("#community-link-title", modal).value.trim(),
      link_url: url,
      link_description: $("#community-link-description", modal).value.trim(),
    });
    if (error) return showError(error, "Could not submit this link.");
    modal.close();
    await loadCommunityLinks();
    toast("Link sent to staff for review.");
  });
}

async function reviewCommunityLink(id, decision) {
  if (!canApprove()) return toast("Only Managers and above can review links.");
  const { error } = await db.rpc("review_community_link", { link_id: id, decision });
  if (error) return showError(error, "Could not review this link.");
  await loadCommunityLinks();
  toast(decision === "Approved" ? "Link approved." : "Link declined.");
}

async function loadTycoonStatus() {
    if (tycoonLoading) return;
    tycoonLoading = true;
    const { data, error } = await db.rpc("get_tycoon_status");
    tycoonLoading = false;
    if (error) {
      showError(error, "Could not load Tycoon. The database game setup may not be installed yet.");
      if (activeView === "tycoon") renderView();
      return;
    }
    tycoonStatus = data;
    if (activeView === "tycoon") renderView();
}

async function runTycoonAction(action) {
    const rpcNames = {
      collect: "collect_tycoon_income",
      upgrade: "buy_tycoon_upgrade",
      damage: "buy_tycoon_damage_upgrade",
      luck: "buy_tycoon_luck_upgrade",
      reward: "buy_tycoon_reward_upgrade",
      boss: "fight_tycoon_boss",
    };
    const { data, error } = await db.rpc(rpcNames[action]);
    if (error) return showError(error, "Tycoon action could not be completed.");
    if (action === "collect") toast(`Collected ${data.toLocaleString()} coins.`);
    else if (action === "upgrade") toast("Income upgrade bought!");
    else if (action === "damage") toast("Damage upgrade bought!");
    else if (action === "luck") toast("Lucky charm upgraded!");
    else if (action === "reward") toast("Bounty boost upgraded!");
    else toast(data.won
      ? `${data.boss_name} defeated with ${data.damage} damage! You earned ${data.reward} coins.`
      : `${data.boss_name} held on. Your ${data.damage} damage still earned experience; try again after the cooldown.`);
    try {
      await refreshOwnProfile();
      await loadTycoonStatus();
    } catch (refreshError) {
      showError(refreshError, "Tycoon action completed, but the display could not refresh.");
    }
}

async function buyTycoonBusiness(businessId) {
  const { error } = await db.rpc("buy_tycoon_business", { business_key: businessId });
  if (error) return showError(error, "Business purchase could not be completed.");
  toast("Business bought! Its income is now earning coins per second.");
  try {
    await refreshOwnProfile();
    await loadTycoonStatus();
  } catch (refreshError) {
    showError(refreshError, "Business bought, but the display could not refresh.");
  }
}

async function refreshOwnProfile() {
  const { data, error } = await db.from("profiles")
    .select("id,username,avatar_url,rank,status,coins,gems,chatpoints")
    .eq("id", profile.id)
    .single();
  if (error) throw error;
  profile = { ...profile, ...data };
  const ownIndex = profiles.findIndex((person) => person.id === profile.id);
  if (ownIndex >= 0) profiles[ownIndex] = { ...profiles[ownIndex], ...profile };
  updateWallet();
}

function renderStaff() {
  if (staffTab === "Commands") return `<div class="command-list">
    <div class="command-row"><code>/help</code><span>Show commands available to your rank.</span><small>Everyone</small></div>
    <div class="command-row"><code>/me &lt;action&gt;</code><span>Share an action in the chat.</span><small>Everyone</small></div>
    <div class="command-row"><code>/rankapp</code><span>Open the rank application form.</span><small>Everyone</small></div>
    <div class="command-row"><code>/warn name reason</code><span>Record a warning.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/mute name 30m reason</code><span>Mute for 1 minute to 7 days; use m, h, or d.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/ban name 1d reason</code><span>Temporarily block access for up to 30 days.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/unmute name reason</code><span>Remove an active mute.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/unban name reason</code><span>Remove an active ban.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/staffnotice &lt;message&gt;</code><span>Post a staff notice to the current channel.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/announce &lt;message&gt;</code><span>Post a community announcement.</span><small>Manager+</small></div>
  </div>`;
  if (staffTab === "Logs") return `<div class="application-list">${moderationActions.length ? moderationActions.map((action) => {
    const actor = profiles.find((person) => person.id === action.actor_id)?.username || "Staff";
    const target = profiles.find((person) => person.id === action.target_id)?.username || "Member";
    const pastTense = { warn: "warned", mute: "muted", ban: "banned", terminate: "terminated", unmute: "unmuted", unban: "unbanned", rank: "changed the rank of" }[action.action] || action.action;
    const expires = action.expires_at ? ` · expires ${new Date(action.expires_at).toLocaleString()}` : "";
    return `<article class="application-card"><div class="application-card-head"><div class="application-person"><strong>${escapeHTML(actor)} ${pastTense} ${escapeHTML(target)}</strong><small>${escapeHTML(new Date(action.created_at).toLocaleString())}${escapeHTML(expires)}</small></div></div><p class="application-answer">${escapeHTML(action.reason)}</p></article>`;
  }).join("") : '<div class="empty-state">No moderation actions yet.</div>'}</div>`;
  const people = profiles.filter((person) => person.id !== profile.id && (staffTab === "Members" ? true : person.rank === staffTab));
  return `<div class="staff-grid">${people.length ? people.map((person) => {
    const rankAssignment = isFounder() && person.status === "active"
      ? `<div class="rank-assignment-control"><select aria-label="Assign rank to ${escapeHTML(person.username)}" data-rank-selection="${person.id}">${RANKS.map((rank) => `<option value="${escapeHTML(rank)}" ${rank === person.rank ? "selected" : ""}>${escapeHTML(rank)}</option>`).join("")}</select><button data-assign-rank="${person.id}">Set rank</button></div>`
      : "";
    return `<article class="staff-card">${avatar(person)}<div class="staff-member-info"><strong>${escapeHTML(person.username)}</strong><small>${rankLabel(person.rank)} ${person.status !== "active" ? `· ${escapeHTML(person.status)}` : ""}</small></div><div class="staff-actions">${person.status === "active" ? ["warn", "mute", "ban", "terminate"].map((action) => `<button data-moderate="${action}" data-user="${person.id}">${action[0].toUpperCase()}${action.slice(1)}</button>`).join("") : ""}</div>${rankAssignment}</article>`;
  }).join("") : '<div class="empty-state">No members in this rank.</div>'}</div>`;
}

function renderStaffPage() {
  const pending = applications.filter((application) => application.status === "Pending").length;
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Private · staff only</div><h1 class="page-title">Staff room</h1><p class="page-description">Look after the community and keep things welcoming.</p></div><button class="secondary-button" data-open-view="applications">Applications ${pending ? `(${pending})` : ""} →</button></div>
    <div class="staff-warning"><strong>Staff note:</strong> Moderation and rank permissions are enforced by Supabase policies and database functions. Only Founders can manually assign ranks.</div>
    <div class="staff-tabs">${["Members", "Homie", "Right Hand Man", "GF", "VIP", "Moderator", "Manager", "Co-Founder", "Founder", "Commands", "Logs"].map((tab) => `<button class="filter-chip ${staffTab === tab ? "active" : ""}" data-staff-tab="${tab}">${tab}</button>`).join("")}</div>
    ${renderStaff()}</section>`;
}

function bindViewEvents() {
  $("#message-form")?.addEventListener("submit", sendMessage);
  $$("[data-delete-message]").forEach((button) => button.addEventListener("click", () => deleteChatMessage(button.dataset.deleteMessage)));
  $("#message-input")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#message-form").requestSubmit();
    }
  });
  $("#upload-avatar")?.addEventListener("click", () => $("#avatar-upload").click());
  $("#emoji-button")?.addEventListener("click", () => {
    const input = $("#message-input");
    input.value += " 🙂";
    input.focus();
  });
  $$("[data-open-view]").forEach((button) => button.addEventListener("click", () => showView(button.dataset.openView)));
  $$("[data-chat-action]").forEach((button) => button.addEventListener("click", async () => {
    if (button.dataset.chatAction === "invite") {
      try {
        await navigator.clipboard.writeText(window.location.href);
        toast("ChatPlace link copied. Anyone can sign up from it.");
      } catch (error) {
        showError(error, `Share this link: ${window.location.href}`);
      }
    } else toast(`${presenceUsers.length} members are online.`);
  }));
  $$("[data-action='apply']").forEach((button) => button.addEventListener("click", openApplicationForm));
  $$("[data-open-suggestion]").forEach((button) => button.addEventListener("click", openSuggestionForm));
  $$("[data-review-suggestion]").forEach((button) => button.addEventListener("click", () => reviewSuggestion(button.dataset.reviewSuggestion)));
  $$("[data-publish-update]").forEach((button) => button.addEventListener("click", openUpdateForm));
  $$("[data-leader-filter]").forEach((button) => button.addEventListener("click", () => { leaderboardFilter = button.dataset.leaderFilter; renderView(); }));
  $$("[data-leader-metric]").forEach((button) => button.addEventListener("click", () => { leaderboardMetric = button.dataset.leaderMetric; renderView(); }));
  $$("[data-shop-category]").forEach((button) => button.addEventListener("click", () => { selectedShopCategory = button.dataset.shopCategory; renderView(); }));
  $$("[data-buy]").forEach((button) => button.addEventListener("click", () => purchaseItem(button.dataset.buy)));
  $$("[data-tycoon-action]").forEach((button) => button.addEventListener("click", () => runTycoonAction(button.dataset.tycoonAction)));
  $$("[data-business-buy]").forEach((button) => button.addEventListener("click", () => buyTycoonBusiness(button.dataset.businessBuy)));
  $$("[data-tycoon-tab]").forEach((button) => button.addEventListener("click", () => {
    tycoonTab = button.dataset.tycoonTab;
    renderView();
  }));
  $$("[data-game]").forEach((button) => button.addEventListener("click", () => {
    if (button.dataset.game === "solitaire") {
      if (!solitaireGame || !solitaireGame.started) startSolitaire();
      activeGame = button.dataset.game;
      renderView();
    } else {
      activeGame = null;
      renderView();
    }
  }));
  $$("[data-solitaire-action]").forEach((button) => button.addEventListener("click", () => playSolitaireAction(button.dataset.solitaireAction, button.dataset.pile)));
  $$("[data-solitaire-card]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    selectSolitaireCard(button.dataset.source, Number(button.dataset.index), Number(button.dataset.pile));
  }));
  $$("[data-solitaire-target]").forEach((target) => target.addEventListener("click", () => {
    if (solitaireSelection && moveSolitaireSelection(target.dataset.solitaireTarget, Number(target.dataset.pile))) renderView();
  }));
  $$("[data-profile-id]").forEach((button) => button.addEventListener("click", () => openMemberProfile(button.dataset.profileId)));
  $("#messages-list")?.addEventListener("scroll", updateJumpButton);
  $("#jump-to-latest")?.addEventListener("click", () => scrollToLatest());
  $$("[data-link-submit]").forEach((button) => button.addEventListener("click", openLinkForm));
  $$("[data-link-review]").forEach((button) => button.addEventListener("click", () => reviewCommunityLink(button.dataset.linkReview, button.dataset.decision)));
  $$("[data-staff-tab]").forEach((button) => button.addEventListener("click", async () => {
    staffTab = button.dataset.staffTab;
    if (staffTab === "Logs") {
      try { await loadModerationActions(); }
      catch (error) { showError(error, "Could not load moderation history."); }
    }
    renderView();
  }));
  $$("[data-moderate]").forEach((button) => button.addEventListener("click", () => moderate(button.dataset.user, button.dataset.moderate)));
  $$("[data-assign-rank]").forEach((button) => button.addEventListener("click", () => {
    const selector = button.closest(".rank-assignment-control").querySelector("select");
    void confirmRankAssignment(button.dataset.assignRank, selector.value);
  }));
  $$("[data-approve]").forEach((button) => button.addEventListener("click", () => reviewApplication(button.dataset.approve, true)));
  $$("[data-reject]").forEach((button) => button.addEventListener("click", () => reviewApplication(button.dataset.reject, false)));
}

async function refreshCommunityAndView() {
  await loadCommunity();
  if (activeView === "chat") await loadMessages();
  renderView();
}

async function sendMessage(event) {
  event.preventDefault();
  const input = $("#message-input");
  const content = input.value.trim();
  if (!content) return;
  if (content.startsWith("/")) {
    input.value = "";
    return runCommand(content);
  }
  const { data, error } = await db.from("messages").insert({
    channel: currentChannel, author_id: profile.id, content,
  }).select("id,channel,author_id,content,created_at").single();
  if (error) return showError(error, "Message was not sent.");
  try {
    if (appendMessage(data)) renderView();
    const currentInput = $("#message-input");
    currentInput.value = "";
    currentInput.focus();
    scrollToLatest();
  } catch (refreshError) {
    showError(refreshError, "Message sent, but the chat could not update.");
  }
}

async function runCommand(raw) {
  const command = raw.trim().split(/\s+/)[0].toLowerCase();
  const args = raw.trim().split(/\s+/).slice(1);
  if (command === "/help") {
    toast(isStaff()
      ? "Commands: /me, /rankapp, /warn, /mute name 30m reason, /ban name 1d reason, /unmute, /unban, /staffnotice, /announce."
      : "Commands: /me and /rankapp.");
    return;
  }
  if (command === "/rankapp") return openApplicationForm();
  if (["/warn", "/mute", "/ban", "/unmute", "/unban"].includes(command)) {
    return runModerationCommand(command, raw.trim().slice(command.length).trim());
  }
  let content;
  if (command === "/me") {
    if (!args.length) return toast("Try /me waves hello");
    content = `* ${profile.username} ${args.join(" ")}`;
  } else if (command === "/announce") {
    if (!canApprove()) return toast("That command is for Managers and above.");
    if (!args.length) return toast("Try /announce followed by your message.");
    content = `📣 Announcement — ${args.join(" ")}`;
  } else if (command === "/staffnotice") {
    if (!isStaff()) return toast("That command is for Moderators and above.");
    if (!args.length) return toast("Try /staffnotice followed by your message.");
    content = `🛡 Staff notice — ${args.join(" ")}`;
  } else {
    return toast("Unknown command. Try /help.");
  }
  const { data, error } = await db.from("messages").insert({ channel: currentChannel, author_id: profile.id, content })
    .select("id,channel,author_id,content,created_at").single();
  if (error) return showError(error, "Command could not be posted.");
  if (appendMessage(data)) renderView();
  scrollToLatest();
}

async function runModerationCommand(command, input) {
  if (!isStaff()) return toast("Moderation commands are for Moderators and above.");
  const targetInput = input.startsWith("@") ? input.slice(1) : input;
  const target = profiles
    .filter((person) => {
      const username = person.username.toLowerCase();
      const normalized = targetInput.toLowerCase();
      return normalized === username || normalized.startsWith(`${username} `);
    })
    .sort((a, b) => b.username.length - a.username.length)[0];
  if (!target) return toast("Couldn't find that member. Use their exact username after the command.");
  const remaining = targetInput.slice(target.username.length).trim();
  const lifting = command === "/unmute" || command === "/unban";
  const actionName = command === "/unmute" ? "mute" : command === "/unban" ? "ban" : command.slice(1);
  let actionReason = remaining;
  let durationMinutes;
  if (command === "/mute" || command === "/ban") {
    const durationMatch = remaining.match(/^(\d+)(m|h|d)\s+([\s\S]+)$/i);
    if (!durationMatch) return toast(`Use ${command} username ${command === "/mute" ? "30m" : "1d"} reason.`);
    const multiplier = { m: 1, h: 60, d: 1440 }[durationMatch[2].toLowerCase()];
    durationMinutes = Number(durationMatch[1]) * multiplier;
    actionReason = durationMatch[3].trim();
    const maxMinutes = command === "/mute" ? 10080 : 43200;
    if (durationMinutes < 1 || durationMinutes > maxMinutes) {
      return toast(command === "/mute" ? "Mute duration must be from 1 minute to 7 days." : "Ban duration must be from 1 minute to 30 days.");
    }
  }
  if (!actionReason) return toast(`Add a reason after ${target.username}.`);
  const rpcName = lifting ? "lift_moderation" : command === "/mute" || command === "/ban" ? "moderate_member_for_duration" : "moderate_member";
  const { error } = await db.rpc(rpcName, {
    target_user_id: target.id,
    action_name: actionName,
    action_reason: actionReason,
    ...(durationMinutes ? { duration_minutes: durationMinutes } : {}),
  });
  if (error) return showError(error, "Moderation command could not be completed.");
  const actionLabel = command === "/warn" ? "warned"
    : command === "/mute" ? `muted for ${durationMatchLabel(durationMinutes)}`
    : command === "/ban" ? `temporarily banned for ${durationMatchLabel(durationMinutes)}`
    : command === "/unmute" ? "unmuted"
    : "unbanned";
  try {
    await loadCommunity();
    const { data, error: logsError } = await db.from("moderation_actions")
      .select("id,actor_id,target_id,action,reason,created_at,expires_at")
      .order("created_at", { ascending: false }).limit(50);
    if (logsError) throw logsError;
    moderationActions = data;
    renderView();
    toast(`${target.username} ${actionLabel}.`);
  } catch (refreshError) {
    showError(refreshError, "Moderation command completed, but staff records could not refresh.");
  }
}

function durationMatchLabel(minutes) {
  if (minutes % 1440 === 0) return `${minutes / 1440} day${minutes === 1440 ? "" : "s"}`;
  if (minutes % 60 === 0) return `${minutes / 60} hour${minutes === 60 ? "" : "s"}`;
  return `${minutes} minute${minutes === 1 ? "" : "s"}`;
}

function openApplicationForm() {
  if (applications.some((application) => application.applicant_id === profile.id && application.status === "Pending")) {
    return toast("You already have a pending rank application.");
  }
  const rankOptions = ["Homie", "Right Hand Man", "GF", "VIP", "Moderator", "Manager", "Co-Founder"]
    .filter((rank) => rankLevel(rank) > rankLevel(profile.rank))
    .map((rank) => `<option>${rank}</option>`).join("");
  if (!rankOptions) return toast("You are already at the highest rank.");
  const modal = showModal("Apply for a rank", `<p class="page-description">A Manager or above will review your application. Only an approved application can change your rank.</p>
    <form id="application-form"><div class="form-field"><label for="application-rank">Rank you'd like to apply for</label><select id="application-rank">${rankOptions}</select></div>
    <div class="form-field"><label for="application-answer">Why would you be a good fit?</label><textarea id="application-answer" maxlength="600" required placeholder="Tell us what you'd bring to the community..."></textarea></div>
    <div class="modal-footer"><button type="button" class="secondary-button modal-cancel">Cancel</button><button class="primary-button" type="submit">Send application</button></div></form>`);
  $(".modal-cancel", modal).addEventListener("click", () => modal.close());
  $("#application-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const answer = $("#application-answer", modal).value.trim();
    if (answer.length < 10) return toast("Please add a little more detail to your application.");
    const { error } = await db.from("rank_applications").insert({
      applicant_id: profile.id, desired_rank: $("#application-rank", modal).value, answer,
    });
    if (error) return showError(error, "Could not send your application.");
    modal.close();
    try { await refreshCommunityAndView(); toast("Your application has been sent."); }
    catch (refreshError) { showError(refreshError, "Application sent, but the list could not refresh."); }
  });
}

async function reviewApplication(id, approve) {
  if (!canApprove()) return toast("Only Managers and above can review applications.");
  const { error } = await db.rpc(approve ? "approve_rank_application" : "review_rank_application", approve
    ? { application_id: id }
    : { application_id: id, decision: "Declined" });
  if (error) return showError(error, "Could not review this application.");
  try {
    await refreshCommunityAndView();
    toast(approve ? "Application approved and rank updated." : "Application declined.");
  } catch (refreshError) { showError(refreshError, "Application reviewed, but the staff view could not refresh."); }
}

async function confirmRankAssignment(targetId, newRank) {
  if (!isFounder()) return toast("Only Founders can manually assign ranks.");
  if (!RANKS.includes(newRank)) return toast("Choose a valid ChatPlace rank.");
  const target = profiles.find((person) => person.id === targetId);
  if (!target || target.status !== "active" || target.id === profile.id) {
    return toast("Only another active member can have their rank changed.");
  }
  if (target.rank === newRank) return toast(`${target.username} already has that rank.`);
  const modal = showModal("Confirm rank change", `<p class="page-description">Change ${escapeHTML(target.username)} from ${escapeHTML(target.rank)} to ${escapeHTML(newRank)}? Rank changes take effect immediately. Granting Founder gives them full rank-management access. Any pending rank application will be declined.</p>
    <form id="rank-assignment-form"><div class="modal-footer"><button type="button" class="secondary-button modal-cancel">Cancel</button><button class="primary-button" type="submit">Confirm rank change</button></div></form>`);
  $(".modal-cancel", modal).addEventListener("click", () => modal.close());
  $("#rank-assignment-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = $("button[type='submit']", event.currentTarget);
    submit.disabled = true;
    const { error } = await db.rpc("assign_member_rank", {
      target_user_id: targetId,
      new_rank: newRank,
    });
    if (error) {
      submit.disabled = false;
      return showError(error, "Could not assign this rank.");
    }
    modal.close();
    try {
      await refreshCommunityAndView();
      toast(`${target.username}'s rank changed to ${newRank}.`);
    } catch (refreshError) {
      showError(refreshError, "Rank changed, but the staff list could not refresh.");
    }
  });
}

async function purchaseItem(itemId) {
  const { error } = await db.rpc("purchase_shop_item", { item_id: itemId });
  if (error) return showError(error, "Could not purchase this item.");
  try {
    await refreshCommunityAndView();
    toast("Item added to your collection!");
  } catch (refreshError) { showError(refreshError, "Purchase completed, but the shop could not refresh."); }
}

async function moderate(targetId, action) {
  const target = profiles.find((person) => person.id === targetId);
  if (!target) return toast("This member is no longer available.");
  const isTimedAction = action === "mute" || action === "ban";
  const durations = action === "mute"
    ? [["10", "10 minutes"], ["60", "1 hour"], ["1440", "24 hours"], ["10080", "7 days"]]
    : [["60", "1 hour"], ["1440", "24 hours"], ["10080", "7 days"], ["43200", "30 days"]];
  const durationField = isTimedAction
    ? `<div class="form-field"><label for="moderation-duration">Duration</label><select id="moderation-duration">${durations.map(([minutes, label]) => `<option value="${minutes}" ${minutes === (action === "mute" ? "1440" : "10080") ? "selected" : ""}>${label}</option>`).join("")}</select></div>`
    : "";
  const modal = showModal(`${action[0].toUpperCase()}${action.slice(1)} member`, `<p class="page-description">This action affects ${escapeHTML(target.username)}. Staff can only moderate members below their own rank.</p>
    <form id="moderation-form">${durationField}<div class="form-field"><label for="moderation-reason">Reason</label><textarea id="moderation-reason" maxlength="300" required placeholder="Community guidelines..."></textarea></div><div class="modal-footer"><button class="secondary-button modal-cancel" type="button">Cancel</button><button class="${action === "warn" ? "primary-button" : "danger-button"}" type="submit">Confirm ${action}</button></div></form>`);
  $(".modal-cancel", modal).addEventListener("click", () => modal.close());
  $("#moderation-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const reason = $("#moderation-reason", modal).value.trim();
    const { error } = await db.rpc(isTimedAction ? "moderate_member_for_duration" : "moderate_member", {
      target_user_id: targetId,
      action_name: action,
      action_reason: reason,
      ...(isTimedAction ? { duration_minutes: Number($("#moderation-duration", modal).value) } : {}),
    });
    if (error) return showError(error, "Moderation action could not be completed.");
    modal.close();
    try {
      await refreshCommunityAndView();
      if (staffTab === "Logs") await loadModerationActions();
      renderView();
      toast(`${target.username} has been ${{ warn: "warned", mute: "muted", ban: "banned", terminate: "terminated" }[action]}.`);
    } catch (refreshError) { showError(refreshError, "Action completed, but staff records could not refresh."); }
  });
}

function openUsernameForm() {
  const modal = showModal("Change username", `<p class="page-description">You’ll use the new username to sign in. Email and password recovery are unavailable, so keep your password safe.</p>
    <form id="username-form"><div class="form-field"><label for="new-username">New username</label><input id="new-username" minlength="3" maxlength="24" pattern="[A-Za-z0-9_ ]+" autocomplete="off" required value="${escapeHTML(profile.username)}" /></div>
    <div class="modal-footer"><button type="button" class="secondary-button modal-cancel">Cancel</button><button class="primary-button" type="submit">Save username</button></div></form>`);
  $(".modal-cancel", modal).addEventListener("click", () => modal.close());
  $("#username-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const username = $("#new-username", modal).value.trim();
    if (!/^[A-Za-z0-9_ ]{3,24}$/.test(username) || /  +/.test(username)) {
      return toast("Use 3–24 letters, numbers, spaces, or underscores. Avoid double spaces.");
    }
    if (username.toLowerCase() === profile.username.toLowerCase()) {
      return toast("That is already your username.");
    }

    const saveButton = $("button[type='submit']", event.currentTarget);
    saveButton.disabled = true;
    const oldUsername = profile.username;
    const oldAlias = authEmailForUsername(oldUsername);
    const newAlias = authEmailForUsername(username);
    const { data, error } = await db.auth.updateUser({
      email: newAlias,
      data: { username },
    });
    if (error) {
      saveButton.disabled = false;
      return showError(error, "Could not update your sign-in username.");
    }
    if (data.user?.email?.toLowerCase() !== newAlias.toLowerCase()) {
      const { error: metadataError } = await db.auth.updateUser({ data: { username: oldUsername } });
      saveButton.disabled = false;
      if (metadataError) return showError(metadataError, "Could not restore your sign-in profile.");
      return toast("Turn off Confirm email in Supabase before changing usernames.");
    }

    const { error: profileError } = await db.rpc("change_username", { new_username: username });
    if (profileError) {
      const { error: rollbackError } = await db.auth.updateUser({
        email: oldAlias,
        data: { username: oldUsername },
      });
      saveButton.disabled = false;
      if (rollbackError) {
        console.error("Could not roll back the username sign-in change.", rollbackError);
        return showError(new Error("The profile update failed and the sign-in name could not be restored. Contact a site administrator before signing out."), "Username update needs administrator help.");
      }
      return showError(profileError, "Could not update your profile username.");
    }

    profile = { ...profile, username };
    const profileIndex = profiles.findIndex((person) => person.id === profile.id);
    if (profileIndex >= 0) profiles[profileIndex] = { ...profiles[profileIndex], username };
    if (presenceSubscription) {
      const { error: presenceError } = await presenceSubscription.track({
        user_id: profile.id, username: profile.username, rank: profile.rank, avatar_url: profile.avatar_url,
      });
      if (presenceError) {
        console.warn("Username changed, but online presence could not refresh.", presenceError);
        toast("Username changed. Your online name will refresh after reconnecting.");
      }
    }
    modal.close();
    renderView();
    toast("Username updated. Use it next time you sign in.");
  });
}

function showModal(title, body, description = "") {
  const modal = $("#modal");
  modal.innerHTML = `<div class="modal-content"><div class="modal-header"><div><h2>${title}</h2><p>${description}</p></div><button class="modal-close" aria-label="Close">×</button></div>${body}</div>`;
  modal.showModal();
  $(".modal-close", modal).addEventListener("click", () => modal.close());
  modal.addEventListener("click", (event) => { if (event.target === modal) modal.close(); }, { once: true });
  return modal;
}

async function openMemberProfile(userId) {
  let member = userId === profile.id
    ? profile
    : profiles.find((person) => person.id === userId)
      || messages.find((message) => message.author.id === userId)?.author;
  let bioAvailable = true;
  try {
    let result = await db.from("profiles")
      .select("id,username,avatar_url,bio,rank,status,coins,gems,chatpoints")
      .eq("id", userId)
      .single();
    if (result.error && ["42703", "PGRST204"].includes(result.error.code)) {
      bioAvailable = false;
      result = await db.from("profiles")
        .select("id,username,avatar_url,rank,status,coins,gems,chatpoints")
        .eq("id", userId)
        .single();
    }
    if (result.error) throw result.error;
    member = { ...member, ...result.data, bio: result.data.bio || "" };
    if (userId === profile.id) profile = { ...profile, ...member };
    const memberIndex = profiles.findIndex((person) => person.id === userId);
    if (memberIndex >= 0) profiles[memberIndex] = { ...profiles[memberIndex], ...member };
  } catch (error) {
    return showError(error, "Could not load this profile.");
  }
  if (!member) return toast("That profile is not available.");
  const isOwnProfile = member.id === profile.id;
  const bioSection = isOwnProfile
    ? bioAvailable
      ? `<form id="bio-form"><div class="form-field"><label for="profile-bio">Your bio</label><textarea id="profile-bio" maxlength="280" placeholder="Tell everyone a little about yourself...">${escapeHTML(member.bio || "")}</textarea><small class="field-hint">Up to 280 characters. Visible to other members.</small></div><button class="secondary-button" type="submit">Save bio</button></form>`
      : '<p class="profile-bio">Run the updated community-interactions.sql migration to enable profile bios.</p>'
    : `<p class="profile-bio">${escapeHTML(member.bio || "No bio yet.")}</p>`;
  const profileActions = isOwnProfile
    ? `<div class="profile-actions"><button class="secondary-button" id="change-username">Change username</button><button class="secondary-button" id="change-avatar">Change profile picture</button><button class="secondary-button" id="sign-out">Sign out</button></div>`
    : "";
  const modal = showModal(
    isOwnProfile ? "Your profile" : `${escapeHTML(member.username)}'s profile`,
    `<div class="profile-panel">${avatar(member)}<div class="application-person"><strong>${escapeHTML(member.username)}</strong><small>${rankLabel(member.rank)}</small></div></div>${bioSection}${profileActions}`
  );
  if (!isOwnProfile) return modal;
  $("#bio-form", modal)?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const bio = $("#profile-bio", modal).value.trim();
    const { data, error } = await db.from("profiles").update({ bio })
      .eq("id", profile.id)
      .select("id,username,avatar_url,bio,rank,status,coins,gems,chatpoints")
      .single();
    if (error) return showError(error, "Could not save your bio.");
    profile = data;
    const ownIndex = profiles.findIndex((person) => person.id === profile.id);
    if (ownIndex >= 0) profiles[ownIndex] = { ...profiles[ownIndex], ...profile };
    modal.close();
    if (activeView === "chat") renderView();
    toast("Bio saved.");
  });
  $("#change-username", modal).addEventListener("click", () => { modal.close(); openUsernameForm(); });
  $("#change-avatar", modal).addEventListener("click", () => { modal.close(); $("#avatar-upload").click(); });
  $("#sign-out", modal).addEventListener("click", logout);
  return modal;
}

function bindGlobalEvents() {
  $$(".nav-item").forEach((button) => button.addEventListener("click", () => showView(button.dataset.view)));
  $("#notification-button").addEventListener("click", openNotifications);
  $("#add-channel").addEventListener("click", async () => {
    const name = window.prompt("Choose a channel name (letters, numbers, hyphens):");
    if (!name) return;
    const slug = name.trim().toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-").replace(/^-|-$/g, "").slice(0, 24);
    if (!slug) return toast("Choose a valid channel name.");
    const { error } = await db.rpc("create_channel", { channel_slug: slug });
    if (error) return showError(error, "Could not create channel.");
    try { await loadCommunity(); renderView(); toast(`#${slug} is ready.`); }
    catch (loadError) { showError(loadError, "Channel created, but the channel list could not refresh."); }
  });
  $("#profile-button").addEventListener("click", () => {
    openMemberProfile(profile.id);
  });
  $("#avatar-upload").addEventListener("change", uploadAvatar);
  $("#wallet-open").addEventListener("click", () => showView("shop"));
  $("#search-input").addEventListener("input", () => { if (activeView === "chat") renderView(); });
  document.addEventListener("keydown", (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault(); $("#search-input").focus();
    }
    if (event.key === "Escape" && $("#modal").open) $("#modal").close();
  });
}

async function deleteChatMessage(messageId) {
  if (!window.confirm("Delete this message? This cannot be undone.")) return;
  const { error } = await db.rpc("delete_chat_message", { message_id: Number(messageId) });
  if (error) return showError(error, "Message could not be deleted.");
  messages = messages.filter((message) => message.id !== Number(messageId));
  if (activeView === "chat") renderView();
  toast("Message deleted.");
}

async function uploadAvatar(event) {
  const file = event.target.files?.[0];
  event.target.value = "";
  if (!file) return;
  if (!file.type.startsWith("image/")) return toast("Choose an image file.");
  if (file.size > 2 * 1024 * 1024) return toast("Profile pictures must be smaller than 2 MB.");
  const extension = file.type.split("/")[1].replace("jpeg", "jpg");
  const path = `${profile.id}/${crypto.randomUUID()}.${extension}`;
  const { error: uploadError } = await db.storage.from("avatars").upload(path, file, { contentType: file.type, cacheControl: "3600" });
  if (uploadError) return showError(uploadError, "Could not upload profile picture.");
  const { data: publicUrl } = db.storage.from("avatars").getPublicUrl(path);
  const previousUrl = profile.avatar_url;
  const { data, error } = await db.from("profiles").update({ avatar_url: publicUrl.publicUrl })
    .eq("id", profile.id).select("id,username,avatar_url,rank,status,coins,gems,chatpoints").single();
  if (error) return showError(error, "Could not update your profile picture.");
  profile = { ...profile, ...data };
  const index = profiles.findIndex((person) => person.id === profile.id);
  if (index >= 0) profiles[index] = profile;
  if (previousUrl?.includes("/avatars/")) {
    const previousPath = decodeURIComponent(previousUrl.split("/avatars/")[1].split("?")[0]);
    const { error: cleanupError } = await db.storage.from("avatars").remove([previousPath]);
    if (cleanupError) console.warn("Old avatar cleanup failed.", cleanupError);
  }
  updateWallet(); renderView(); toast("Profile picture updated.");
}

async function selectChannel(channel) {
  currentChannel = channel;
  $("#search-input").value = "";
  renderSidebarChannels();
  $("#top-context").textContent = `# ${currentChannel}`;
  try {
    await subscribeMessages();
    showView("chat");
  } catch (error) { showError(error, "Could not open this channel."); }
}

function start() {
  const configured = SUPABASE_URL.startsWith("https://")
    && !SUPABASE_URL.includes("YOUR_PROJECT")
    && SUPABASE_ANON_KEY
    && !SUPABASE_ANON_KEY.includes("YOUR_SUPABASE");
  if (!configured) {
    renderAuth();
    return;
  }
  db = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true },
    realtime: { params: { eventsPerSecond: 5 } },
  });
  bindGlobalEvents();
  renderAuth();
  db.auth.onAuthStateChange((_event, nextSession) => {
    queueMicrotask(() => onSession(nextSession));
  });
  db.auth.getSession().then(({ data, error }) => {
    if (error) return showError(error, "Could not restore your sign-in.");
    if (data.session) onSession(data.session);
    else renderAuth();
  }).catch((error) => showError(error, "Could not connect to ChatPlace."));
}

start();
