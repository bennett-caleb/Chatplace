import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "./config.js";

const RANKS = ["Member", "Homie", "Right Hand Man", "GF", "VIP", "Moderator", "Admin", "Manager", "Advisor", "Co-Founder", "Founder"];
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
let advisorCustomCosmetics = [];
let advisorCosmeticsReady = false;
let memberInventories = [];
let inventoryLoadedUserIds = new Set();
let profileLookupIds = new Set();
let moderationActions = [];
let presenceUsers = [];
let tycoonStatus;
let tycoonExtras = null;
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
let leaderboardMetric = "gems";
let staffTab = "Members";
let authMode = "login";
let authMessage = "";
let authUsername = "";
let messageSubscription;
let hiSubscription;
let chatControlSubscription;
let dmSubscription;
let presenceSubscription;
let notificationSubscription;
let emergencyControlSubscription;
let notifications = [];
let pendingLoad = false;
let hiOverlayTimer;
let replyTargetId = null;
let chatMediaFile = null;
let friendships = [];
let fishingResult = null;
let memoryGame = null;
let dmPeer = null;
let dmMediaFile = null;
let lastHiAnnouncementId = null;
let communityUpdateReady = false;
let chatControlReady = false;
let chatLocked = false;
let emergencyControlReady = false;
let emergencyLocked = false;
let emergencyReason = "";
let emergencyTargets = [];
let friendsFeatureReady = false;
let messageExtensionsReady = false;
let cosmeticEquipReady = false;
let migrationNoticeShown = false;

const isStaff = () => rankLevel(profile?.rank) >= rankLevel("Moderator");
const canApprove = () => rankLevel(profile?.rank) >= rankLevel("Manager");
const isFounder = () => profile?.rank === "Founder";
const canViewCommandReference = () => rankLevel(profile?.rank) >= rankLevel("Co-Founder");
const canLockChat = () => rankLevel(profile?.rank) >= rankLevel("Advisor");
const canSendCurrentChannel = () => currentChannel === "staffchat" ? isStaff() : !chatLocked;

function authEmailForUsername(username, domain = AUTH_ALIAS_DOMAIN) {
  const normalized = username.trim().toLowerCase();
  const encoded = btoa(normalized).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return `user-${encoded}@${domain}`;
}

async function loadFriendships() {
  const { data, error } = await db.from("friendships")
    .select("id,requester_id,recipient_id,status,created_at")
    .or(`requester_id.eq.${profile.id},recipient_id.eq.${profile.id}`)
    .order("created_at", { ascending: false });
  if (error) throw error;
  friendships = data;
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

async function signStorageImage(bucket, path) {
  const { data, error } = await db.storage.from(bucket).createSignedUrl(path, 3600);
  if (error) throw error;
  return data.signedUrl;
}

function isMissingDatabaseFeature(error) {
  return ["42P01", "42703", "PGRST204", "PGRST205"].includes(error?.code);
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
  if (hiSubscription) {
    await db.removeChannel(hiSubscription);
    hiSubscription = null;
  }
  if (chatControlSubscription) {
    await db.removeChannel(chatControlSubscription);
    chatControlSubscription = null;
  }
  if (dmSubscription) {
    await db.removeChannel(dmSubscription);
    dmSubscription = null;
  }
  if (dmPeer && $("#modal").open) $("#modal").close();
  dmPeer = null;
  dmMediaFile = null;
  if (presenceSubscription) {
    await db.removeChannel(presenceSubscription);
    presenceSubscription = null;
  }
  if (notificationSubscription) {
    await db.removeChannel(notificationSubscription);
    notificationSubscription = null;
  }
  if (emergencyControlSubscription) {
    await db.removeChannel(emergencyControlSubscription);
    emergencyControlSubscription = null;
  }
}

async function onSession(nextSession) {
  session = nextSession;
  if (!session) {
    profile = null;
    profiles = [];
    messages = [];
    notifications = [];
    chatLocked = false;
    chatControlReady = false;
    emergencyControlReady = false;
    emergencyLocked = false;
    emergencyReason = "";
    emergencyTargets = [];
    tycoonExtras = null;
    cosmeticEquipReady = false;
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
    const emergencyStatus = await db.rpc("get_emergency_control_status");
    const missingEmergencyRpc = ["PGRST202", "42883"].includes(emergencyStatus.error?.code);
    if (emergencyStatus.error && !isMissingDatabaseFeature(emergencyStatus.error) && !missingEmergencyRpc) {
      throw emergencyStatus.error;
    }
    emergencyControlReady = !emergencyStatus.error && Boolean(emergencyStatus.data);
    emergencyLocked = emergencyStatus.data?.is_locked === true;
    emergencyReason = emergencyStatus.data?.reason || "";
    emergencyTargets = emergencyStatus.data?.eligible_accounts || [];
    if (emergencyLocked && emergencyControlReady) {
      if (emergencyStatus.data.account_active !== true) {
        await closeRealtime();
        $("#app-shell").classList.add("hidden");
        $("#auth-gate").classList.remove("hidden");
        $("#auth-content").innerHTML = `<div class="page-eyebrow">Account unavailable</div><h1 class="page-title">You can't join ChatPlace right now</h1><p class="page-description">Your account is inactive or has an active ban. Contact a Founder if you believe this is a mistake.</p><button class="secondary-button auth-signout" id="blocked-signout">Sign out</button>`;
        $("#blocked-signout").addEventListener("click", logout);
        return;
      }
      if (!emergencyStatus.data.profile?.id) throw new Error("The emergency status did not include your current account.");
      profile = { ...emergencyStatus.data.profile, chat_background: "default" };
      $("#auth-gate").classList.add("hidden");
      $("#app-shell").classList.remove("hidden");
      updateWallet();
      await subscribeEmergencyControl();
      showView(activeView);
      return;
    }
    const { data: ownProfile, error } = await db.from("profiles")
      .select("id,username,avatar_url,rank,status,coins,gems")
      .eq("id", session.user.id).single();
    if (error) throw error;
    profile = { ...ownProfile, chat_background: "default" };
    let accountActive = profile.status === "active";
    if (emergencyControlReady) {
      accountActive = emergencyStatus.data.account_active === true;
    } else if (accountActive) {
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
    if (emergencyControlReady) await subscribeEmergencyControl();
    await subscribePresence();
    await subscribeMessages();
    if (chatControlReady) await subscribeChatControl();
    if (communityUpdateReady) await subscribeHiAnnouncements();
    else if (!migrationNoticeShown) {
      migrationNoticeShown = true;
      toast("Run supabase/community-update.sql to enable the newest community features.");
    }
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
    db.from("profiles").select("id,username,avatar_url,rank,status,coins,gems").order("gems", { ascending: false }),
    db.from("channels").select("slug").order("created_at", { ascending: true }),
    db.from("rank_applications").select("id,applicant_id,desired_rank,answer,status,created_at,reviewer_id").order("created_at", { ascending: false }),
    db.from("shop_items").select("id,name,description,category,price,currency,icon,effect_type,effect_value,required_rank").eq("active", true),
    db.from("inventory").select("user_id,item_id,purchased_at,equipped").eq("user_id", profile.id).order("purchased_at", { ascending: false }),
    db.from("community_rules").select("id").eq("id", true).maybeSingle(),
    db.from("friendships").select("id,requester_id,recipient_id,status,created_at").or(`requester_id.eq.${profile.id},recipient_id.eq.${profile.id}`).order("created_at", { ascending: false }),
    db.from("chat_control").select("is_locked").eq("id", true).maybeSingle(),
    db.from("advisor_custom_cosmetics").select("user_id,custom_title,title_color,effect_id,effect_color"),
    db.from("emergency_control").select("is_locked,reason,updated_at").eq("id", true).maybeSingle(),
  ]);
  const failed = results.slice(0, 3).find((result) => result.error);
  if (failed) throw failed.error;
  let shopItemsResult = results[3];
  if (shopItemsResult.error && isMissingDatabaseFeature(shopItemsResult.error)) {
    shopItemsResult = await db.from("shop_items")
      .select("id,name,description,category,price,currency,icon,effect_type,effect_value")
      .eq("active", true);
  }
  if (shopItemsResult.error) throw shopItemsResult.error;
  let ownInventoryResult = results[4];
  cosmeticEquipReady = !ownInventoryResult.error;
  if (ownInventoryResult.error && isMissingDatabaseFeature(ownInventoryResult.error)) {
    cosmeticEquipReady = false;
    ownInventoryResult = await db.from("inventory")
      .select("user_id,item_id,purchased_at")
      .eq("user_id", profile.id)
      .order("purchased_at", { ascending: false });
  }
  if (ownInventoryResult.error) throw ownInventoryResult.error;
  const rulesResult = results[5];
  if (rulesResult.error && !isMissingDatabaseFeature(rulesResult.error)) throw rulesResult.error;
  communityUpdateReady = !rulesResult.error;
  const friendshipsResult = results[6];
  if (friendshipsResult.error && !isMissingDatabaseFeature(friendshipsResult.error)) throw friendshipsResult.error;
  friendsFeatureReady = communityUpdateReady && !friendshipsResult.error;
  const chatControlResult = results[7];
  if (chatControlResult.error && !isMissingDatabaseFeature(chatControlResult.error)) throw chatControlResult.error;
  chatControlReady = !chatControlResult.error;
  chatLocked = chatControlResult.data?.is_locked === true;
  const advisorCosmeticsResult = results[8];
  if (advisorCosmeticsResult.error && !isMissingDatabaseFeature(advisorCosmeticsResult.error)) {
    throw advisorCosmeticsResult.error;
  }
  advisorCosmeticsReady = !advisorCosmeticsResult.error;
  advisorCustomCosmetics = advisorCosmeticsResult.data || [];
  const emergencyControlResult = results[9];
  if (emergencyControlResult.error && !isMissingDatabaseFeature(emergencyControlResult.error)) {
    throw emergencyControlResult.error;
  }
  emergencyControlReady = !emergencyControlResult.error && Boolean(emergencyControlResult.data);
  emergencyLocked = emergencyControlResult.data?.is_locked === true;
  emergencyReason = emergencyControlResult.data?.reason || "";
  [profiles, channels, applications] = results.slice(0, 3).map((result) => result.data);
  shopItems = shopItemsResult.data;
  memberInventories = [
    ...memberInventories.filter((item) => item.user_id !== profile.id),
    ...ownInventoryResult.data,
  ];
  inventory = memberInventories.filter((item) => item.user_id === profile.id).map((item) => item.item_id);
  friendships = friendshipsResult.data || [];
  inventoryLoadedUserIds.add(profile.id);
  profile = profiles.find((item) => item.id === session.user.id) || profile;
  if (communityUpdateReady) {
    const { data: preferences, error: preferencesError } = await db.from("profiles")
      .select("chat_background").eq("id", profile.id).single();
    if (preferencesError) throw preferencesError;
    profile = { ...profile, ...preferences };
    const ownIndex = profiles.findIndex((person) => person.id === profile.id);
    if (ownIndex >= 0) profiles[ownIndex] = { ...profiles[ownIndex], ...profile };
  }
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
      if (payload.new.event_type === "friend_request") {
        void loadFriendships()
          .then(() => { if (activeView === "friends") renderView(); })
          .catch((error) => showError(error, "Could not refresh friend requests."));
      }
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

async function openCommunityRules() {
  if (!communityUpdateReady) return toast("Run supabase/community-update.sql to enable editable community rules.");
  const { data, error } = await db.from("community_rules").select("rules,updated_at").eq("id", true).single();
  if (error) return showError(error, "Could not load community rules.");
  const canEdit = canApprove();
  const body = canEdit
    ? `<form id="community-rules-form"><div class="form-field"><label for="community-rules-text">Community rules</label><textarea id="community-rules-text" maxlength="4000" rows="10" ${canEdit ? "" : "readonly"}>${escapeHTML(data.rules)}</textarea></div><div class="modal-footer"><span class="field-hint">Only Managers and above can edit these rules.</span><button class="primary-button" type="submit">Save rules</button></div></form>`
    : `<div class="rules-copy">${escapeHTML(data.rules)}</div><p class="field-hint">Last updated ${escapeHTML(new Date(data.updated_at).toLocaleString())}.</p>`;
  const modal = showModal("Community rules", body);
  $("#community-rules-form", modal)?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const rules = $("#community-rules-text", modal).value.trim();
    const { error: saveError } = await db.rpc("update_community_rules", { new_rules: rules });
    if (saveError) return showError(saveError, "Could not save community rules.");
    modal.close();
    toast("Community rules updated.");
  });
}

async function deleteChannel(slug) {
  if (!window.confirm(`Delete #${slug} and its messages? This cannot be undone.`)) return;
  const { error } = await db.rpc("delete_channel", { channel_slug: slug });
  if (error) return showError(error, "Could not delete this channel.");
  try {
    if (currentChannel === slug) {
      currentChannel = "general";
      replyTargetId = null;
      await subscribeMessages();
    }
    await loadCommunity();
    showView("chat");
    toast(`#${slug} was deleted.`);
  } catch (refreshError) {
    showError(refreshError, "Channel deleted, but the channel list could not refresh.");
  }
}

function renderSidebarChannels() {
  const visibleChannels = channels.filter((channel) => channel.slug !== "staffchat" || isStaff());
  $(".channel-list").innerHTML = visibleChannels.map((channel) =>
    `<div class="channel-row"><button class="channel ${channel.slug === currentChannel ? "active" : ""}" data-channel="${escapeHTML(channel.slug)}"><span>#</span> ${escapeHTML(channel.slug)}</button>${rankLevel(profile?.rank) >= rankLevel("Admin") && !["general", "staffchat"].includes(channel.slug) ? `<button class="channel-delete" data-delete-channel="${escapeHTML(channel.slug)}" aria-label="Delete ${escapeHTML(channel.slug)} channel" title="Delete channel">×</button>` : ""}</div>`
  ).join("");
  $$(".channel").forEach((button) => button.addEventListener("click", () => selectChannel(button.dataset.channel)));
  $$("[data-delete-channel]").forEach((button) => button.addEventListener("click", () => deleteChannel(button.dataset.deleteChannel)));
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
  if (emergencyLocked) view = "chat";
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
    friends: "Friends & messages",
  })[view] || "ChatPlace";
  $("#rightbar").classList.toggle("hidden", view !== "chat" || emergencyLocked);
  if (!emergencyLocked && view === "suggestions") void loadSuggestions();
  else if (!emergencyLocked && view === "updates") void loadSiteUpdates();
  else if (!emergencyLocked && view === "links") void loadCommunityLinks();
  else if (!emergencyLocked && view === "friends" && friendsFeatureReady) {
    void loadFriendships()
      .then(() => { if (activeView === "friends") renderView(); })
      .catch((error) => showError(error, "Could not load your friends."));
  }
  else if (!emergencyLocked && view === "staff" && staffTab === "Logs") {
    void loadModerationActions()
      .then(() => { if (activeView === "staff") renderView(); })
      .catch((error) => showError(error, "Could not load moderation history."));
  }
  renderView();
  if (!emergencyLocked && view === "chat") scrollToLatest(false);
  if (!emergencyLocked && view === "tycoon") {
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
  const offlineLimit = tycoonExtras ? 86400 : 18000;
  const elapsedSeconds = Math.min(offlineLimit, Math.max(0, Math.floor((Date.now() - new Date(tycoonStatus.last_claim_at).getTime()) / 1000)));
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
  if (emergencyLocked) root.innerHTML = renderEmergencyLockdown();
  else if (activeView === "chat") root.innerHTML = renderChat();
  else if (activeView === "tycoon") root.innerHTML = renderTycoon();
  else if (activeView === "games") root.innerHTML = renderGames();
  else if (activeView === "links") root.innerHTML = renderLinks();
  else if (activeView === "suggestions") root.innerHTML = renderSuggestions();
  else if (activeView === "updates") root.innerHTML = renderUpdates();
  else if (activeView === "leaderboard") root.innerHTML = renderLeaderboard();
  else if (activeView === "applications") root.innerHTML = renderApplications();
  else if (activeView === "shop") root.innerHTML = renderShop();
  else if (activeView === "staff") root.innerHTML = renderStaffPage();
  else if (activeView === "friends") root.innerHTML = renderFriends();
  if (!emergencyLocked && activeView === "chat") renderRightbar();
  bindViewEvents();
  bindMessagesListEvents();
}

function renderEmergencyLockdown() {
  const targets = emergencyTargets.length ? emergencyTargets : profiles
    .filter((person) => person.status === "active" && person.id !== profile.id
      && rankLevel(person.rank) < rankLevel(profile.rank))
    .sort((left, right) => left.username.localeCompare(right.username));
  const founderControls = isFounder()
    ? `<div class="emergency-founder-controls"><button class="primary-button" type="button" data-emergency-unlock>Disable emergency lockdown</button>
      <form class="emergency-disable-form" id="emergency-disable-form"><h2>Disable a compromised account</h2><p>Founder-only. This bans the selected lower-ranked account until a Founder reviews and unbans it.</p><label class="form-field">Account<select name="target-user" required><option value="">Choose account</option>${targets.map((person) => `<option value="${escapeHTML(person.id)}">${escapeHTML(person.username)} · ${escapeHTML(person.rank)}</option>`).join("")}</select></label><label class="form-field">Reason<textarea name="reason" maxlength="250" required placeholder="Why access is being revoked"></textarea></label><button class="danger-button" type="submit" ${targets.length ? "" : "disabled"}>Disable account</button></form></div>`
    : '<p class="emergency-contact">A Founder has been notified. Please wait while access is restored.</p>';
  return `<section class="page-wrap emergency-lockdown"><div class="emergency-shield" aria-hidden="true">⛨</div><div class="page-eyebrow">CHATPLACE SAFETY MODE</div><h1 class="page-title">Emergency lockdown is active</h1><p class="page-description">Chat, game actions, account changes, and other member write actions are temporarily paused. Your account is not banned; access will return when a Founder ends the lockdown.</p>${emergencyReason ? `<div class="application-tip emergency-reason"><strong>Reason</strong>${escapeHTML(emergencyReason)}</div>` : ""}${founderControls}</section>`;
}

function renderChat() {
  const channelExists = channels.some((channel) => channel.slug === currentChannel);
  const composerDisabled = !channelExists
    || (currentChannel === "staffchat" && !isStaff())
    || (chatLocked && currentChannel !== "staffchat");
  const query = $("#search-input").value.trim().toLowerCase();
  const replyingTo = messages.find((message) => message.id === replyTargetId);
  const visibleMessages = messages.filter((message) => !query || message.content.toLowerCase().includes(query) || message.author.username.toLowerCase().includes(query));
  const cosmeticsByUser = getMessageCosmetics();
  return `<section class="chat-layout">
    <div class="chat-head"><div class="channel-title"><span class="hash-mark">#</span><div><h1>${escapeHTML(currentChannel)}</h1><p>${currentChannel === "staffchat" ? "Private channel for staff." : currentChannel === "general" ? "The place for everything and everyone." : `Welcome to ${escapeHTML(currentChannel)}.`}</p></div></div>
      <div class="chat-head-actions">${communityUpdateReady ? '<button data-chat-action="rules">Community rules</button>' : ""}<button data-chat-action="members">♙ ${presenceUsers.length} online</button><button data-chat-action="invite">＋ Invite</button></div>
    </div>
    ${chatLocked ? `<div class="chat-lock-banner" role="status"><span>Public chat is paused. Staff can continue in <strong>#staffchat</strong>.</span>${isStaff() && currentChannel !== "staffchat" ? '<button type="button" class="secondary-button" data-open-staffchat>Open staffchat</button>' : ""}</div>` : ""}
    <div class="message-area">
      <div class="messages chat-bg-${escapeHTML(profile.chat_background || "default")}" id="messages-list"><div class="date-divider">RECENT MESSAGES</div>
        ${visibleMessages.map((message) => renderMessage(message, cosmeticsByUser)).join("")}
        ${visibleMessages.length ? "" : `<div class="empty-state">${query ? "No messages match your search." : "It's quiet in here. Start the conversation."}</div>`}
      </div>
      <button class="jump-to-latest hidden" id="jump-to-latest" type="button">↓ Jump to latest</button>
    </div>
    <div class="composer-wrap">${replyTargetId ? `<div class="reply-composer"><span>Replying to <strong>${escapeHTML(replyingTo?.author.username || "message")}</strong> · ${escapeHTML(replyingTo?.content || "Original message unavailable")}</span><button type="button" id="cancel-reply" aria-label="Cancel reply">×</button></div>` : ""}<form class="composer" id="message-form">${messageExtensionsReady && canSendCurrentChannel() ? '<button type="button" class="attach-button" aria-label="Attach image or GIF" title="Attach image or GIF" id="attach-chat-image">＋</button>' : ""}
      <textarea id="message-input" rows="1" maxlength="1000" placeholder="${chatLocked && currentChannel !== "staffchat" ? "Public chat is paused" : currentChannel === "staffchat" ? "Message staff privately" : `Message #${escapeHTML(currentChannel)}`}" aria-label="Write a message" ${composerDisabled ? "disabled" : ""}></textarea>
      <button type="button" class="emoji-button" aria-label="Add a smile" id="emoji-button">☺</button><button class="send-button" aria-label="Send message" type="submit">↑</button>
    </form>${chatMediaFile ? `<div class="attachment-preview">📎 ${escapeHTML(chatMediaFile.name)} <button type="button" id="remove-chat-image" aria-label="Remove attachment">×</button></div>` : ""}<div class="composer-hint"><span><b>Enter</b> to send · <b>/help</b> for commands</span><span>Messages earn gems ◆</span></div></div>
  </section>`;
}

function getMessageCosmetics() {
  const itemsById = new Map(shopItems.map((item) => [item.id, item]));
  const cosmeticsByUser = new Map();
  for (const custom of advisorCustomCosmetics) {
    const cosmetics = [];
    if (custom.custom_title) {
      cosmetics.push({
        id: `custom-title-${custom.user_id}`,
        user_id: custom.user_id,
        category: "Titles",
        effect_type: "title",
        name: custom.custom_title,
        custom_color: custom.title_color,
      });
    }
    if (custom.effect_id && custom.effect_id !== "none") {
      cosmetics.push({
        id: custom.effect_id,
        user_id: custom.user_id,
        category: "Name effects",
        effect_type: "effect",
        name: custom.effect_id,
        custom_color: custom.effect_color,
      });
    }
    if (cosmetics.length) cosmeticsByUser.set(custom.user_id, cosmetics);
  }
  for (const entry of memberInventories) {
    if (cosmeticEquipReady && !entry.equipped) continue;
    const item = itemsById.get(entry.item_id);
    if (!item) continue;
    if (!cosmeticsByUser.has(entry.user_id)) cosmeticsByUser.set(entry.user_id, []);
    cosmeticsByUser.get(entry.user_id).push(item);
  }
  return cosmeticsByUser;
}

function renderMessage(message, cosmeticsByUser) {
  const user = message.author;
  const time = new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const formatted = escapeHTML(message.content).replace(/@([A-Za-z][\w ]{0,24})/g, '<span class="mention">@$1</span>');
  const ownedItems = cosmeticsByUser.get(user.id) || [];
  const colorItem = ownedItems.find((item) => item.effect_type === "color");
  const nameEffect = ownedItems.find((item) => item.effect_type === "effect");
  const nameEffectClass = ["stardust", "golden-hour", "fire", "glitch", "neon-pulse", "ice", "toxic", "electric", "shadow", "rainbow"]
    .concat(["advisor-aura", "void-flare"])
    .includes(nameEffect?.id) ? nameEffect.id : "";
  const authorStyles = [
    colorItem ? `color:${escapeHTML(colorItem.effect_value)}` : "",
    nameEffect?.custom_color ? `--name-effect-color:${escapeHTML(nameEffect.custom_color)}` : "",
    nameEffect?.custom_color ? `text-shadow:0 0 8px ${escapeHTML(nameEffect.custom_color)},0 0 18px ${escapeHTML(nameEffect.custom_color)}` : "",
  ].filter(Boolean).join(";");
  const nameTags = ownedItems.filter((item) => item.effect_type === "tag" && item.category !== "Titles").slice(0, 3);
  const titleItem = ownedItems.find((item) => item.category === "Titles");
  const canDelete = message.author_id === profile.id
    || (isStaff() && rankLevel(profile.rank) > rankLevel(user.rank || "Member"));
  const deleteButton = canDelete
    ? `<button class="message-delete" data-delete-message="${message.id}" aria-label="Delete message" title="Delete message">Delete</button>`
    : "";
  const replyPreview = message.reply_to
    ? `<div class="message-reply-preview">↪ ${escapeHTML(message.reply_to.profiles?.username || "Member")}: ${escapeHTML(message.reply_to.content || "Original message unavailable")}</div>`
    : "";
  const image = message.image_url
    ? message.image_url.startsWith("https://")
      ? `<a href="${escapeHTML(message.image_url)}" target="_blank" rel="noopener noreferrer"><img class="message-image" src="${escapeHTML(message.image_url)}" alt="Shared image" loading="lazy" /></a>`
      : ""
    : "";
  return `<article class="message" id="message-${message.id}">${avatar(user)}<div class="message-main"><div class="message-meta"><button class="message-author ${nameEffectClass ? `name-effect ${nameEffectClass}` : ""}" data-profile-id="${escapeHTML(user.id)}" style="${authorStyles}">${escapeHTML(user.username)}</button>${titleItem ? `<span class="shop-title" ${titleItem.custom_color ? `style="color:${escapeHTML(titleItem.custom_color)}"` : ""}>${escapeHTML(titleItem.name)}</span>` : ""}${nameTags.map((item) => `<span class="shop-tag">${escapeHTML(item.name)}</span>`).join("")}${user.rank !== "Member" ? rankLabel(user.rank) : ""}<time>${escapeHTML(time)}</time>${deleteButton}${messageExtensionsReady ? `<button class="message-reply" data-reply-message="${message.id}" aria-label="Reply to message">Reply</button>` : ""}</div>${replyPreview}<div class="message-text">${formatted}</div>${image}</div></article>`;
}

async function loadMessages() {
  let result = await db.from("messages")
    .select("id,channel,author_id,content,created_at,reply_to_id,image_url,profiles!messages_author_id_fkey(id,username,rank,avatar_url)")
    .eq("channel", currentChannel).order("created_at", { ascending: false }).limit(60);
  if (result.error && isMissingDatabaseFeature(result.error)) {
    messageExtensionsReady = false;
    result = await db.from("messages")
      .select("id,channel,author_id,content,created_at,profiles!messages_author_id_fkey(id,username,rank,avatar_url)")
      .eq("channel", currentChannel).order("created_at", { ascending: false }).limit(60);
  } else {
    messageExtensionsReady = !result.error;
  }
  const { data, error } = result;
  if (error) throw error;
  await loadInventoryForUsers(data.map((row) => row.author_id));
  const replyIds = [...new Set(data.map((row) => row.reply_to_id).filter(Boolean))];
  const repliesById = new Map();
  if (replyIds.length) {
    const { data: replies, error: repliesError } = await db.from("messages")
      .select("id,channel,content,profiles!messages_author_id_fkey(username)")
      .in("id", replyIds)
      .eq("channel", currentChannel);
    if (repliesError) showError(repliesError, "Could not load reply previews.");
    else replies.forEach((reply) => repliesById.set(reply.id, reply));
  }
  let imageSignError;
  const withSignedImages = await Promise.all(data.reverse().map(async (row) => {
    if (!row.image_url || row.image_url.startsWith("https://")) return row;
    try {
      return { ...row, image_url: await signStorageImage("chat-media", row.image_url) };
    } catch (error) {
      imageSignError ||= error;
      return { ...row, image_url: null };
    }
  }));
  if (imageSignError) showError(imageSignError, "Some chat images could not be loaded.");
  messages = withSignedImages.map((row) => ({
    ...row,
    reply_to: repliesById.get(row.reply_to_id) || null,
    author: row.profiles || profiles.find((item) => item.id === row.author_id) || { id: row.author_id, username: "Member", rank: "Member" },
  }));
}

async function loadInventoryForUsers(userIds) {
  const missingIds = [...new Set(userIds)].filter((id) => !inventoryLoadedUserIds.has(id));
  if (!missingIds.length) return;
  const loadInventory = (includeEquipped) => db.from("inventory")
    .select(includeEquipped ? "user_id,item_id,purchased_at,equipped" : "user_id,item_id,purchased_at")
    .in("user_id", missingIds)
    .order("purchased_at", { ascending: false });
  let { data, error } = await loadInventory(cosmeticEquipReady);
  if (error && cosmeticEquipReady && isMissingDatabaseFeature(error)) {
    cosmeticEquipReady = false;
    ({ data, error } = await loadInventory(false));
  }
  if (error) throw error;
  memberInventories.push(...data);
  missingIds.forEach((id) => inventoryLoadedUserIds.add(id));
}

function appendMessage(row) {
  if (messages.some((message) => message.id === row.id)) return false;
  const knownAuthor = row.profiles || profiles.find((person) => person.id === row.author_id);
  const author = knownAuthor
    || { id: row.author_id, username: "Member", rank: "Member" };
  const replyTarget = row.reply_to_id ? messages.find((message) => message.id === row.reply_to_id) : null;
  messages = [...messages, { ...row, reply_to: row.reply_to || (replyTarget ? { content: replyTarget.content, profiles: { username: replyTarget.author.username } } : null), author }]
    .sort((left, right) => new Date(left.created_at) - new Date(right.created_at))
    .slice(-60);
  if (row.image_url && !row.image_url.startsWith("https://")) {
    void signStorageImage("chat-media", row.image_url)
      .then((signedUrl) => {
        const message = messages.find((entry) => entry.id === row.id);
        if (!message) return;
        message.image_url = signedUrl;
        if (activeView === "chat") renderMessagesListInPlace();
      })
      .catch((error) => showError(error, "Could not load this chat image."));
  }
  if (!knownAuthor && !profileLookupIds.has(row.author_id)) {
    profileLookupIds.add(row.author_id);
    void db.from("profiles")
      .select("id,username,avatar_url,rank,status,coins,gems")
      .eq("id", row.author_id)
      .single()
      .then(({ data, error }) => {
        if (error) throw error;
        profiles.push(data);
        const message = messages.find((entry) => entry.id === row.id);
        if (message) message.author = data;
        if (activeView === "chat") renderMessagesListInPlace();
      })
      .catch((error) => showError(error, "Could not load this message author."))
      .finally(() => profileLookupIds.delete(row.author_id));
  }
  if (!inventoryLoadedUserIds.has(author.id)) {
    void loadInventoryForUsers([author.id])
      .then(() => { if (activeView === "chat") renderMessagesListInPlace(); })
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

function renderMessagesListInPlace() {
  const messageList = $("#messages-list");
  if (!messageList || activeView !== "chat") return;
  const previousScrollTop = messageList.scrollTop;
  const wasNearBottom = messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 60;
  const query = $("#search-input").value.trim().toLowerCase();
  const visibleMessages = messages.filter((message) =>
    !query || message.content.toLowerCase().includes(query) || message.author.username.toLowerCase().includes(query)
  );
  const cosmeticsByUser = getMessageCosmetics();
  messageList.innerHTML = `<div class="date-divider">RECENT MESSAGES</div>
    ${visibleMessages.map((message) => renderMessage(message, cosmeticsByUser)).join("")}
    ${visibleMessages.length ? "" : `<div class="empty-state">${query ? "No messages match your search." : "It's quiet in here. Start the conversation."}</div>`}`;
  if (wasNearBottom) scrollToLatest(false);
  else {
    messageList.scrollTop = previousScrollTop;
    updateJumpButton();
  }
  bindMessagesListEvents();
}

function bindMessagesListEvents() {
  const messageList = $("#messages-list");
  if (!messageList) return;
  $$("[data-delete-message]", messageList).forEach((button) =>
    button.addEventListener("click", () => deleteChatMessage(button.dataset.deleteMessage))
  );
  $$("[data-reply-message]", messageList).forEach((button) =>
    button.addEventListener("click", () => {
      replyTargetId = Number(button.dataset.replyMessage);
      renderChatPreservingPosition();
      $("#message-input")?.focus();
    })
  );
  $$("[data-profile-id]", messageList).forEach((button) =>
    button.addEventListener("click", () => openMemberProfile(button.dataset.profileId))
  );
}

function renderChatPreservingPosition() {
  const messageList = $("#messages-list");
  if (!messageList || activeView !== "chat") return renderView();
  const previousScrollTop = messageList.scrollTop;
  const wasNearBottom = messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 60;
  const input = $("#message-input");
  const draft = input?.value || "";
  const hadInputFocus = document.activeElement === input;
  renderView();
  const currentInput = $("#message-input");
  if (currentInput) currentInput.value = draft;
  if (hadInputFocus) currentInput?.focus();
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
      const added = appendMessage(payload.new);
      if (added && activeView === "chat") renderMessagesListInPlace();
    })
    .on("postgres_changes", {
      event: "DELETE", schema: "public", table: "messages",
    }, (payload) => {
      const remaining = messages.filter((message) => message.id !== payload.old.id);
      if (remaining.length !== messages.length) {
        messages = remaining;
        if (activeView === "chat") renderMessagesListInPlace();
      }
    })
    .on("postgres_changes", {
      event: "UPDATE", schema: "public", table: "profiles",
      filter: `id=eq.${profile.id}`,
    }, (payload) => {
      const updatedProfile = payload.new;
      const previousRank = updatedProfile.id === profile.id ? profile.rank : null;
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
        if (previousRank !== profile.rank) {
          if (!isStaff() && currentChannel === "staffchat") {
            currentChannel = "general";
            messages = [];
            replyTargetId = null;
            renderSidebarChannels();
            if (activeView === "chat") renderView();
            void subscribeMessages()
              .then(() => { if (activeView === "chat") renderView(); })
              .catch((error) => showError(error, "Could not switch away from the staff channel."));
          } else {
            void loadCommunity()
              .then(() => { renderSidebarChannels(); if (activeView === "chat") renderView(); })
              .catch((error) => showError(error, "Could not refresh channels after your rank changed."));
          }
        }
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

function showHiAnnouncement(announcement, preview = false) {
  if (!preview && announcement.id === lastHiAnnouncementId) return;
  if (!preview) lastHiAnnouncementId = announcement.id;
  const overlay = document.createElement("div");
  overlay.className = `hi-announcement rank-${rankClass(announcement.rank)}`;
  overlay.innerHTML = `<div class="hi-card"><span class="hi-rank">${escapeHTML(announcement.rank)}</span><strong>HI!</strong><span class="hi-byline">${escapeHTML(announcement.username)} says hello to everyone</span></div>`;
  overlay.setAttribute("role", "status");
  overlay.setAttribute("aria-live", "assertive");
  document.body.append(overlay);
  window.clearTimeout(hiOverlayTimer);
  hiOverlayTimer = window.setTimeout(() => overlay.remove(), preview ? 2800 : 5000);
}

async function subscribeHiAnnouncements() {
  if (hiSubscription) await db.removeChannel(hiSubscription);
  hiSubscription = db.channel("chatplace-hi")
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "hi_announcements" }, (payload) => {
      showHiAnnouncement(payload.new);
    })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("The live /hi connection could not be established.");
    });
}

async function subscribeChatControl() {
  if (chatControlSubscription) await db.removeChannel(chatControlSubscription);
  chatControlSubscription = db.channel("chatplace-chat-control")
    .on("postgres_changes", {
      event: "UPDATE", schema: "public", table: "chat_control", filter: "id=eq.true",
    }, (payload) => {
      chatLocked = payload.new.is_locked;
      if (activeView === "chat" || activeView === "staff") renderView();
    })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("Chat lock status could not connect in real time.");
    });
}

async function subscribeEmergencyControl() {
  if (emergencyControlSubscription) await db.removeChannel(emergencyControlSubscription);
  emergencyControlSubscription = db.channel("chatplace-emergency-control")
    .on("postgres_changes", {
      event: "UPDATE", schema: "public", table: "emergency_control", filter: "id=eq.true",
    }, (payload) => {
      const wasLocked = emergencyLocked;
      emergencyLocked = payload.new.is_locked === true;
      emergencyReason = payload.new.reason || "";
      if (wasLocked && !emergencyLocked) {
        window.location.reload();
        return;
      }
      if (activeView) renderView();
      if (!wasLocked && emergencyLocked) toast("Emergency lockdown is active. Chat and game actions are paused.");
    })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") {
        toast("Emergency status updates could not connect. Server-side protections remain active.");
      }
    });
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
  const leaders = [...profiles].filter((person) => person.status === "active").sort((a, b) => b.gems - a.gems).slice(0, 5);
  $("#rightbar").innerHTML = `<section class="right-section"><div class="right-heading"><h3>Here right now</h3><span class="online-count"><i class="online-dot"></i>${presenceUsers.length} online</span></div>
    ${online.length ? online.map((person) => `<div class="online-person">${avatar(person)}<div class="person-info"><strong>${escapeHTML(person.username)}</strong><small>${person.user_id === profile.id ? "You're here" : "Hanging out"}</small></div><span class="person-status">●</span></div>`).join("") : '<p class="empty-side">You are the first one here. Say hi!</p>'}</section>
    <div class="right-divider"></div>
    <section class="right-section"><div class="right-heading"><h3>Community stars</h3><button data-open-view="leaderboard">See all →</button></div>
    ${leaders.map((person, index) => `<div class="leader-row"><span class="leader-rank">${String(index + 1).padStart(2, "0")}</span>${avatar(person)}<div class="leader-details"><strong>${escapeHTML(person.username)}</strong><small>${person.gems.toLocaleString()} gems</small></div><span class="leader-score">◆</span></div>`).join("")}</section>
    <div class="welcome-card"><span class="welcome-icon">✦</span><strong>Good vibes live here.</strong><p>Be kind, be curious, and give everyone room to be themselves. Welcome to ChatPlace.</p></div>`;
}

function renderLeaderboard() {
  const scoreKey = leaderboardMetric === "cash" ? "coins" : "gems";
  const scoreLabel = leaderboardMetric === "cash" ? "COINS" : "GEMS";
  const scoreIcon = leaderboardMetric === "cash" ? "●" : "◆";
  const people = profiles.filter((person) => person.status === "active")
    .filter((person) => leaderboardFilter === "All members" || (leaderboardFilter === "Staff" ? rankLevel(person.rank) >= rankLevel("Moderator") : person.rank === "VIP"))
    .sort((a, b) => b[scoreKey] - a[scoreKey]);
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">A little friendly competition</div><h1 class="page-title">${leaderboardMetric === "cash" ? "Coins leaderboard" : "Gems leaderboard"}</h1><p class="page-description">${leaderboardMetric === "cash" ? "See who has earned the most coins." : "The people making ChatPlace feel like home. Earn gems by joining the conversation."}</p></div><button class="secondary-button" data-open-view="chat">← Back to chat</button></div>
    <div class="filter-row">${["All members", "Staff", "VIP"].map((filter) => `<button class="filter-chip ${leaderboardFilter === filter ? "active" : ""}" data-leader-filter="${filter}">${filter}</button>`).join("")}</div>
    <div class="filter-row">${[["gems", "Gems"], ["cash", "Coins"]].map(([metric, label]) => `<button class="filter-chip ${leaderboardMetric === metric ? "active" : ""}" data-leader-metric="${metric}">${label}</button>`).join("")}</div>
    <div class="leaderboard-card"><div class="leaderboard-head"><span>RANK</span><span>MEMBER</span><span>COMMUNITY RANK</span><span>${scoreLabel}</span></div>
    ${people.map((person, index) => `<div class="leaderboard-item ${person.id === profile.id ? "current-user" : ""}"><span class="table-rank">${String(index + 1).padStart(2, "0")}</span><div class="leader-person">${avatar(person)}<strong>${escapeHTML(person.username)}${person.id === profile.id ? " (you)" : ""}</strong></div><span>${rankLabel(person.rank)}</span><strong class="leader-points">${scoreIcon} ${person[scoreKey].toLocaleString()}</strong></div>`).join("")}
    ${people.length ? "" : '<div class="empty-state">No members in this group yet.</div>'}</div></section>`;
}

function renderApplications() {
  const ownApplication = applications.some((application) => application.applicant_id === profile.id && application.status === "Pending");
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Grow with us</div><h1 class="page-title">Rank applications</h1><p class="page-description">Want to help make this community even better? Tell us what you'd bring to the team.</p></div><button class="primary-button" data-action="apply" ${ownApplication ? "disabled" : ""}>${ownApplication ? "Application pending" : "＋ Apply for a rank"}</button></div>
    <div class="application-intro"><div class="application-tip"><strong>How rank applications work</strong>Share what motivates you, what you'd contribute, and how you see yourself helping the community. Manager rank and above review applications.</div><div class="application-tip"><strong>Ranks to grow into</strong>Homie · Right Hand Man · GF · VIP · Moderator · Admin · Manager · Advisor · Co-Founder<br>Rank changes only happen after an approved application.</div></div>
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
  const canCustomize = rankLevel(profile.rank) >= rankLevel("Advisor");
  const custom = advisorCustomCosmetics.find((item) => item.user_id === profile.id);
  const customEditor = !canCustomize ? ""
    : !advisorCosmeticsReady
      ? '<div class="application-tip"><strong>Advisor cosmetics are ready to unlock.</strong> Run supabase/advisor-cosmetics.sql after supabase/equip-shop-items.sql.</div>'
      : `<section class="advisor-cosmetics-editor"><div class="page-eyebrow">ADVISOR+ CUSTOM COSMETICS</div><h2>Create your own look</h2><p class="page-description">Set a personal title and build a name effect from a safe style and your own glow color.</p><form id="advisor-cosmetics-form"><div class="advisor-cosmetics-fields"><label class="form-field">Custom title <input name="custom-title" maxlength="32" value="${escapeHTML(custom?.custom_title || "")}" placeholder="Up to 32 characters" /></label><label class="form-field">Title color <input name="title-color" type="color" value="${escapeHTML(custom?.title_color || "#f5f3ff")}" /></label><label class="form-field">Name effect <select name="effect-id">${[["none", "None"], ["stardust", "Stardust"], ["golden-hour", "Golden hour"], ["fire", "Fire"], ["glitch", "Glitch"], ["neon-pulse", "Neon pulse"], ["ice", "Ice"], ["toxic", "Toxic"], ["electric", "Electric"], ["shadow", "Shadow"], ["rainbow", "Rainbow"], ["advisor-aura", "Advisor aura"], ["void-flare", "Void flare"]].map(([value, label]) => `<option value="${value}" ${value === (custom?.effect_id || "none") ? "selected" : ""}>${label}</option>`).join("")}</select></label><label class="form-field">Effect color <input name="effect-color" type="color" value="${escapeHTML(custom?.effect_color || "#cdbbff")}" /></label></div><button class="primary-button" type="submit">Save custom cosmetics</button></form></section>`;
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Make it yours</div><h1 class="page-title">The community shop</h1><p class="page-description">Equip up to three tags and one title, name color, and effect. Switch your owned cosmetics whenever you like. Earn gems by joining the conversation.</p>${cosmeticEquipReady ? "" : '<p class="field-hint">Run supabase/equip-shop-items.sql to enable cosmetic loadouts.</p>'}</div><div class="shop-balances"><span class="balance-chip">● ${profile.coins}</span><span class="balance-chip">◆ ${profile.gems}</span></div></div>
    ${customEditor}
    <div class="shop-tabs">${SHOP_CATEGORIES.map((category) => `<button class="filter-chip ${selectedShopCategory === category ? "active" : ""}" data-shop-category="${category}">${category}</button>`).join("")}</div>
    <div class="shop-grid">${items.map((item) => {
      const ownedItem = memberInventories.find((entry) => entry.user_id === profile.id && entry.item_id === item.id);
      const owned = Boolean(ownedItem);
      const equipped = cosmeticEquipReady && ownedItem?.equipped;
      const equipable = ["Tags", "Titles", "Name colors", "Name effects"].includes(item.category);
      const currency = item.currency === "gems" ? "◆" : "●";
      const action = !owned
        ? `<button class="buy-button" data-buy="${escapeHTML(item.id)}">Get item</button>`
        : !cosmeticEquipReady
          ? '<button class="buy-button owned" disabled>Owned</button>'
          : !equipable
            ? '<button class="buy-button owned" disabled>Owned</button>'
          : `<button class="buy-button ${equipped ? "owned" : ""}" ${equipped ? "disabled" : `data-equip="${escapeHTML(item.id)}"`}>${equipped ? "Equipped" : "Equip"}</button>`;
      return `<article class="shop-item"><div class="item-art ${item.category === "Tags" ? "tag-art" : item.category === "Name effects" ? "effect-art" : ""}">${escapeHTML(item.icon)}</div>${item.required_rank ? `<small class="rank-exclusive">${escapeHTML(item.required_rank)}+</small>` : ""}<h3>${escapeHTML(item.name)}</h3><p>${escapeHTML(item.description)}</p><div class="item-buy"><span class="item-price ${item.currency === "gems" ? "gems" : ""}">${currency} ${item.price}</span>${action}</div></article>`;
    }).join("")}</div></section>`;
}

function renderTycoon() {
  if (!tycoonStatus || tycoonStatus.level === undefined || tycoonStatus.luck_level === undefined) {
    const setupMessage = tycoonLoading
      ? "Loading your Tycoon…"
      : "Run the games-links-tycoon.sql database update to unlock the 40-tier boss path and new upgrades.";
    return `<section class="page-wrap"><div class="page-eyebrow">Build your little empire</div><h1 class="page-title">ChatPlace Tycoon</h1><p class="page-description">Grow your business, build your level, and take on bosses.</p><div class="empty-state">${setupMessage}</div></section>`;
  }
  const offlineLimit = tycoonExtras ? 86400 : 18000;
  const elapsedSeconds = Math.min(offlineLimit, Math.max(0, Math.floor((Date.now() - new Date(tycoonStatus.last_claim_at).getTime()) / 1000)));
  const claimAmount = elapsedSeconds * tycoonStatus.income_per_second;
  const xpToNext = tycoonStatus.xp_to_next_level;
  const xpProgress = xpToNext ? Math.min(100, (tycoonStatus.experience / xpToNext) * 100) : 100;
  const bossReadyAt = tycoonStatus.boss_ready_at ? new Date(tycoonStatus.boss_ready_at) : null;
  const bossCooldown = bossReadyAt && bossReadyAt > new Date()
    ? `Ready in ${Math.ceil((bossReadyAt - new Date()) / 60000)} min`
    : "Ready to fight";
  const maxUpgradeLevel = tycoonExtras?.upgrade_cap || (communityUpdateReady ? 70 : 20);
  const bossTierCount = communityUpdateReady ? 50 : 40;
  const upgrades = [
    { key: "income", level: tycoonStatus.upgrade_level, cost: tycoonStatus.upgrade_cost, max: maxUpgradeLevel, icon: "🏪", title: "Business income", text: `Earn ${tycoonStatus.income_per_second} coins per second. Next level increases income by 1 coin each second.`, action: "upgrade" },
    { key: "damage", level: tycoonStatus.damage_level, cost: tycoonStatus.damage_upgrade_cost, max: maxUpgradeLevel, icon: "⚔️", title: "Boss damage", text: `Deal ${tycoonStatus.damage} damage per fight. Each upgrade improves your chance to defeat a boss.`, action: "damage" },
    { key: "luck", level: tycoonStatus.luck_level, cost: tycoonStatus.luck_upgrade_cost, max: maxUpgradeLevel, icon: "🍀", title: "Lucky charm", text: `Add ${tycoonStatus.luck_bonus}% to your boss win chance.`, action: "luck" },
    { key: "reward", level: tycoonStatus.reward_level, cost: tycoonStatus.reward_upgrade_cost, max: maxUpgradeLevel, icon: "💰", title: "Bounty boost", text: `Increase boss coin rewards by ${tycoonStatus.reward_bonus}%.`, action: "reward" },
  ];
  const businesses = tycoonStatus.businesses || [];
  const businessCatalog = businesses.length
    ? `<div class="business-grid">${businesses.map((business) => `<article class="business-tile"><span class="business-icon">${escapeHTML(business.icon)}</span><div class="business-details"><strong>${escapeHTML(business.name)}</strong><small>${business.income_per_second.toLocaleString()} coins / sec · Owned: ${business.owned}</small></div><button class="business-buy" data-business-buy="${escapeHTML(business.id)}" ${business.owned >= 100 || profile.coins < business.next_cost ? "disabled" : ""}>${business.owned >= 100 ? "Maxed" : `● ${business.next_cost.toLocaleString()}`}</button></article>`).join("")}</div>`
    : '<div class="empty-state">Run community-interactions.sql to unlock the 50 businesses.</div>';
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Build your little empire</div><h1 class="page-title">ChatPlace Tycoon</h1><p class="page-description">Earn coins every second, level up, upgrade your damage, and challenge bosses.</p></div><div class="shop-balances"><span class="balance-chip">● ${profile.coins} coins</span></div></div>
    <article class="tycoon-level-card"><div><span class="level-pill">LEVEL ${tycoonStatus.level}</span><span class="title-pill">${escapeHTML(tycoonStatus.title)}</span><strong class="tycoon-xp-label">${tycoonStatus.level >= 100 ? "Max level" : `${tycoonStatus.experience} / ${xpToNext} XP`}</strong></div><div class="xp-track"><span style="width:${xpProgress}%"></span></div></article>
    <div class="tycoon-tabs"><button class="filter-chip ${tycoonTab === "bosses" ? "active" : ""}" data-tycoon-tab="bosses">Bosses · ${bossTierCount} tiers</button><button class="filter-chip ${tycoonTab === "upgrades" ? "active" : ""}" data-tycoon-tab="upgrades">Upgrades · ${maxUpgradeLevel * 4} levels</button><button class="filter-chip ${tycoonTab === "pets" ? "active" : ""}" data-tycoon-tab="pets">Pets · ${tycoonExtras?.pets?.length || 0}</button></div>
    ${tycoonTab === "bosses" ? `<div class="boss-overview"><div><span class="page-eyebrow">CURRENT CHALLENGE</span><strong>Tier ${tycoonStatus.boss_level} of ${bossTierCount}</strong><small>${tycoonStatus.boss_wins} victories · next tier every 3 victories</small></div><div class="boss-tier-track">${Array.from({ length: bossTierCount }, (_, index) => `<span class="${index + 1 < tycoonStatus.boss_level ? "cleared" : index + 1 === tycoonStatus.boss_level ? "current" : ""}" title="Tier ${index + 1}"></span>`).join("")}</div></div>
      <div class="tycoon-grid boss-grid">
        <article class="tycoon-card business-card"><div class="tycoon-art">🏪</div><div class="page-eyebrow">PASSIVE INCOME</div><h2>Corner Shop</h2><p>Earn ${tycoonStatus.income_per_second} coins per second. Income banks for up to ${tycoonExtras ? "24 hours" : "5 hours"}.</p><button class="primary-button" data-tycoon-action="collect" ${claimAmount < 10 ? "disabled" : ""}>${claimAmount < 10 ? `Collect in ${Math.max(0, 10 - elapsedSeconds)} sec` : `Collect ${claimAmount.toLocaleString()} coins`}</button></article>
        <article class="tycoon-card boss-card"><div class="tycoon-art">🐉</div><div class="page-eyebrow">BOSS TIER ${tycoonStatus.boss_level} / ${bossTierCount}</div><h2>${escapeHTML(tycoonStatus.boss_name)}</h2><p>Your damage: ${tycoonStatus.damage} · Boss health: ${tycoonStatus.boss_health}. Win ● ${tycoonStatus.boss_reward.toLocaleString()}. ${bossCooldown}.</p><button class="danger-button" data-tycoon-action="boss" ${bossCooldown !== "Ready to fight" ? "disabled" : ""}>Challenge boss</button><small class="boss-wins">${tycoonStatus.boss_wins} boss wins · ${tycoonStatus.boss_level >= bossTierCount ? "Final tier reached!" : `${bossTierCount - tycoonStatus.boss_level} tiers remain`}</small></article>
      </div>
      <div class="application-tip tycoon-tip"><strong>Boss path</strong>Defeat bosses to earn coins and XP. Every three victories unlocks the next tier, up to ${bossTierCount}. Prepare with upgrades before each fight.</div>
    ` : tycoonTab === "upgrades" ? `<div class="tycoon-grid upgrade-grid">${upgrades.map((upgrade) => `<article class="tycoon-card upgrade-card"><div class="tycoon-art">${upgrade.icon}</div><div class="page-eyebrow">LEVEL ${upgrade.level} / ${upgrade.max}</div><h2>${upgrade.title}</h2><p>${upgrade.text}</p><button class="secondary-button" data-tycoon-action="${upgrade.action}" ${upgrade.level >= upgrade.max || profile.coins < upgrade.cost ? "disabled" : ""}>${upgrade.level >= upgrade.max ? "Max level" : `Upgrade · ● ${upgrade.cost.toLocaleString()}`}</button></article>`).join("")}</div>
      <section class="business-catalog"><div class="page-heading-row"><div><div class="page-eyebrow">BUILD YOUR EMPIRE</div><h2>50 Money Makers</h2><p class="page-description">Buy businesses with coins. Each one adds passive coins per second.</p></div></div>${businessCatalog}</section>
      ${tycoonExtras ? `<section class="tycoon-extras-grid">${tycoonExtras.vip_daily_eligible ? `<article class="tycoon-card tycoon-feature-card"><div class="tycoon-art">🎁</div><div class="page-eyebrow">VIP DAILY BONUS</div><h2>Daily reward</h2><p>VIP and higher can claim 1,000 coins and 25 gems once every 24 hours.</p><button class="secondary-button" data-tycoon-vip ${tycoonExtras.vip_daily_available ? "" : "disabled"}>${tycoonExtras.vip_daily_available ? "Claim daily reward" : "Reward already claimed"}</button></article>` : ""}<article class="tycoon-card tycoon-feature-card"><div class="tycoon-art">✦</div><div class="page-eyebrow">PERMANENT INCOME BOOST</div><h2>Prestige ${tycoonExtras.prestige_level}</h2><p>Current multiplier: ×${Number(tycoonExtras.income_multiplier).toFixed(2)}. Reach level 100 to reset your level and upgrades for a permanent bonus.</p><button class="secondary-button" data-tycoon-prestige ${tycoonStatus.level < 100 || tycoonExtras.prestige_level >= 1000 ? "disabled" : ""}>${tycoonExtras.prestige_level >= 1000 ? "Maximum prestige" : tycoonStatus.level < 100 ? `Reach level 100 · ${tycoonStatus.level}/100` : "Prestige"}</button></article></section>` : ""}
      <section class="mining-coming-soon"><div class="mining-icon">⛏</div><div><span class="page-eyebrow">COMING SOON</span><h2>Mining</h2><p>Dig for rare finds, discover new materials, and power up your Tycoon empire.</p></div><span class="coming-soon-pill">IN DEVELOPMENT</span></section>
    ` : `<section class="tycoon-pets"><div class="page-heading-row"><div><div class="page-eyebrow">YOUR TYCOON COMPANIONS</div><h2>Pet collection</h2><p class="page-description">Pets multiply your empire's passive coin income. Owned pets stay yours when unequipped.</p></div></div>${tycoonExtras ? `<div class="tycoon-grid pet-grid">${tycoonExtras.pets.map((pet) => `<article class="tycoon-card pet-card"><div class="tycoon-art">🐾</div><div class="page-eyebrow">${pet.owned ? pet.equipped ? "EQUIPPED" : "OWNED" : "COMPANION"}</div><h2>${escapeHTML(pet.name)}</h2><p>${escapeHTML(pet.description)} Income boost: ×${Number(pet.income_multiplier).toFixed(2)}.</p><button class="${pet.owned ? "secondary-button" : "primary-button"}" ${pet.equipped ? "disabled" : `data-pet-${pet.owned ? "equip" : "buy"}="${escapeHTML(pet.id)}" ${!pet.owned && profile.coins < pet.price ? "disabled" : ""}`}>${pet.equipped ? "Equipped" : pet.owned ? "Equip pet" : `Adopt · ● ${pet.price.toLocaleString()}`}</button></article>`).join("")}</div>` : '<div class="empty-state">Run supabase/tycoon-expansion.sql after the other migrations to unlock pets, prestige, VIP rewards, and 24-hour offline income.</div>'}</section>`}
    <div class="application-tip tycoon-tip"><strong>Level up and show off</strong>Earn XP from your business and boss fights. Unlock titles like Shop Owner, Tycoon, Boss Breaker, and Coin Legend.</div>
    </section>`;
}

function renderGames() {
  if (activeGame === "fishing") return renderFishingGame();
  if (activeGame === "memory") return renderMemoryGame();
  if (activeGame !== "solitaire") {
    return `<section class="page-wrap"><div class="page-eyebrow">Take a break</div><h1 class="page-title">Games</h1><p class="page-description">Play a quick game while you hang out in ChatPlace.</p>
      <div class="game-catalog"><button class="game-tile" data-game="solitaire"><span class="game-tile-art">🂡</span><strong>Solitaire</strong><small>Classic Klondike · draw one</small><span class="primary-button">Play now</span></button><button class="game-tile" data-game="fishing" ${communityUpdateReady ? "" : "disabled"}><span class="game-tile-art">🎣</span><strong>Fishing</strong><small>${communityUpdateReady ? "Cast a line and earn coins" : "Run the community update migration to unlock"}</small><span class="primary-button">${communityUpdateReady ? "Go fishing" : "Coming soon"}</span></button><button class="game-tile" data-game="memory"><span class="game-tile-art">🧠</span><strong>Memory Match</strong><small>Find all six matching pairs</small><span class="primary-button">Play now</span></button></div></section>`;
  }
  if (!solitaireGame?.started) startSolitaire();
  return renderSolitaire();
}

function renderFriends() {
  if (!friendsFeatureReady) {
    return `<section class="page-wrap"><div class="page-eyebrow">Your community</div><h1 class="page-title">Friends & messages</h1><p class="page-description">Run supabase/community-update.sql to enable friends and private messages.</p></section>`;
  }
  const incoming = friendships.filter((friendship) => friendship.status === "pending" && friendship.recipient_id === profile.id);
  const outgoing = friendships.filter((friendship) => friendship.status === "pending" && friendship.requester_id === profile.id);
  const accepted = friendships.filter((friendship) => friendship.status === "accepted");
  const memberFor = (friendship) => profiles.find((person) => person.id === (friendship.requester_id === profile.id ? friendship.recipient_id : friendship.requester_id));
  const memberCard = (friendship, kind) => {
    const person = kind === "incoming"
      ? profiles.find((member) => member.id === friendship.requester_id)
      : memberFor(friendship);
    if (!person) return "";
    const actions = kind === "incoming"
      ? `<button class="primary-button" data-friend-action="accept" data-request="${friendship.id}">Accept</button><button class="secondary-button" data-friend-action="decline" data-request="${friendship.id}">Decline</button>`
      : kind === "outgoing"
        ? `<span class="friend-pending">Request sent</span>`
        : `<button class="secondary-button" data-open-dm="${person.id}">Message</button><button class="secondary-button" data-friend-action="remove" data-user="${person.id}">Remove</button>`;
    return `<article class="friend-card">${avatar(person)}<div class="friend-info"><strong>${escapeHTML(person.username)}</strong><small>${rankLabel(person.rank)}</small></div><div class="friend-actions">${actions}</div></article>`;
  };
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Your community</div><h1 class="page-title">Friends & messages</h1><p class="page-description">Manage friend requests and open a private conversation.</p></div></div>
    ${incoming.length ? `<h2 class="section-title">Friend requests · ${incoming.length}</h2><div class="friend-list">${incoming.map((item) => memberCard(item, "incoming")).join("")}</div>` : ""}
    <h2 class="section-title">Your friends · ${accepted.length}</h2><div class="friend-list">${accepted.length ? accepted.map((item) => memberCard(item, "accepted")).join("") : '<div class="empty-state">No friends yet. Click a name in chat to send a request.</div>'}</div>
    ${outgoing.length ? `<h2 class="section-title">Sent requests</h2><div class="friend-list">${outgoing.map((item) => memberCard(item, "outgoing")).join("")}</div>` : ""}</section>`;
}

async function handleFriendAction(action, userId, requestId) {
  const rpcName = action === "send" ? "send_friend_request"
    : action === "accept" || action === "decline" ? "respond_friend_request"
      : "remove_friend";
  const args = action === "send" || action === "remove"
    ? { target_id: userId }
    : { request_id: Number(requestId), accept_request: action === "accept" };
  const { error } = await db.rpc(rpcName, args);
  if (error) return showError(error, "Could not update your friends list.");
  try {
    await loadCommunity();
    if ($("#modal").open && userId) {
      $("#modal").close();
      await openMemberProfile(userId);
    } else renderView();
    toast(action === "send" ? "Friend request sent." : action === "accept" ? "Friend request accepted." : "Friends list updated.");
  } catch (refreshError) {
    showError(refreshError, "Your friends list changed, but could not refresh.");
  }
}

async function openDirectMessage(userId) {
  if (!communityUpdateReady) return toast("Run supabase/community-update.sql to enable private messages.");
  const peer = profiles.find((person) => person.id === userId);
  if (!peer || peer.status !== "active") return toast("That member is not available.");
  dmPeer = peer;
  const modal = $("#modal");
  if (dmSubscription) {
    await db.removeChannel(dmSubscription);
    dmSubscription = null;
  }
  const renderMessages = async () => {
    const previousInput = $("#dm-input", modal);
    const draft = previousInput?.value || "";
    const hadInputFocus = document.activeElement === previousInput;
    const { data, error } = await db.from("direct_messages")
      .select("id,sender_id,recipient_id,content,image_url,created_at")
      .or(`and(sender_id.eq.${profile.id},recipient_id.eq.${peer.id}),and(sender_id.eq.${peer.id},recipient_id.eq.${profile.id})`)
      .order("created_at", { ascending: false }).limit(50);
    if (error) return showError(error, "Could not load this conversation.");
    let imageSignError;
    const conversation = await Promise.all(data.reverse().map(async (message) => {
      if (!message.image_url) return message;
      try {
        return { ...message, image_url: await signStorageImage("dm-media", message.image_url) };
      } catch (error) {
        imageSignError ||= error;
        return { ...message, image_url: null };
      }
    }));
    if (imageSignError) showError(imageSignError, "Some private images could not be loaded.");
    modal.innerHTML = `<div class="modal-content dm-modal"><div class="modal-header"><div><h2>Message ${escapeHTML(peer.username)}</h2><p>Only you and ${escapeHTML(peer.username)} can read this conversation.</p></div><button class="modal-close" aria-label="Close">×</button></div>
      <div class="dm-thread">${conversation.map((message) => `<article class="dm-message ${message.sender_id === profile.id ? "mine" : ""}"><strong>${message.sender_id === profile.id ? "You" : escapeHTML(peer.username)}</strong><p>${escapeHTML(message.content)}</p>${message.image_url ? `<img class="message-image" src="${escapeHTML(message.image_url)}" alt="Shared image" loading="lazy" />` : ""}<time>${escapeHTML(new Date(message.created_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }))}</time></article>`).join("") || '<div class="empty-state">Start a private conversation.</div>'}</div>
      <form class="dm-composer" id="dm-form"><textarea id="dm-input" maxlength="1000" placeholder="Write a private message…" aria-label="Private message"></textarea><label class="secondary-button dm-attach">＋ Image/GIF<input id="dm-image" type="file" accept="image/jpeg,image/png,image/webp,image/gif" hidden /></label><button class="primary-button" type="submit">Send</button></form></div>`;
    if (!modal.open) modal.showModal();
    $(".modal-close", modal).addEventListener("click", () => modal.close());
    $("#dm-image", modal).addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (!file) return;
      if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type) || file.size > 5 * 1024 * 1024) {
        event.target.value = "";
        toast("Choose a JPG, PNG, WebP, or GIF smaller than 5 MB.");
        return;
      }
      dmMediaFile = file;
      toast(`Attachment ready: ${file.name}`);
    });
    $("#dm-form", modal).addEventListener("submit", (event) => {
      event.preventDefault();
      void sendDirectMessage();
    });
    $("#dm-input", modal).value = draft;
    if (hadInputFocus) $("#dm-input", modal).focus();
    $(".dm-thread", modal).scrollTop = $(".dm-thread", modal).scrollHeight;
  };
  try {
    await renderMessages();
  } catch (error) {
    showError(error, "Could not open this private conversation.");
    return;
  }
  dmSubscription = db.channel(`direct-messages:${profile.id}:${peer.id}`)
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "direct_messages", filter: `sender_id=eq.${peer.id}` }, () => { if (dmPeer?.id === peer.id) void renderMessages().catch((error) => showError(error, "Could not refresh private messages.")); })
    .on("postgres_changes", { event: "INSERT", schema: "public", table: "direct_messages", filter: `sender_id=eq.${profile.id}` }, () => { if (dmPeer?.id === peer.id) void renderMessages().catch((error) => showError(error, "Could not refresh private messages.")); })
    .subscribe((status) => {
      if (status === "CHANNEL_ERROR" || status === "TIMED_OUT") toast("Private messages could not connect in real time.");
    });
  modal.onclose = () => {
    if (dmSubscription) void db.removeChannel(dmSubscription);
    dmSubscription = null;
    dmPeer = null;
    dmMediaFile = null;
  };
}

async function sendDirectMessage() {
  if (!dmPeer) return;
  const content = $("#dm-input").value.trim();
  if (!content && !dmMediaFile) return;
  let imageUrl = null;
  let uploadedPath = null;
  if (dmMediaFile) {
    const extension = dmMediaFile.type.split("/")[1].replace("jpeg", "jpg");
    uploadedPath = `${profile.id}/${dmPeer.id}/${crypto.randomUUID()}.${extension}`;
    const { error } = await db.storage.from("dm-media").upload(uploadedPath, dmMediaFile, { contentType: dmMediaFile.type, cacheControl: "3600" });
    if (error) return showError(error, "Could not upload this attachment.");
    imageUrl = uploadedPath;
  }
  const peerId = dmPeer.id;
  const { error } = await db.rpc("send_direct_message", { target_id: peerId, message_text: content, attachment_url: imageUrl });
  if (error) {
    if (uploadedPath) {
      const { error: cleanupError } = await db.storage.from("dm-media").remove([uploadedPath]);
      if (cleanupError) console.warn("Unsent direct-message attachment cleanup failed.", cleanupError);
    }
    return showError(error, "Could not send this private message.");
  }
  dmMediaFile = null;
  if (dmPeer?.id === peerId) {
    const input = $("#dm-input");
    if (input) input.value = "";
    await openDirectMessage(peerId);
  }
}

async function catchFish() {
  if (!communityUpdateReady) return toast("Run supabase/community-update.sql to enable Fishing.");
  const button = $("[data-fish-cast]");
  if (button) button.disabled = true;
  const { data, error } = await db.rpc("fish_for_coins");
  if (error) {
    if (button) button.disabled = false;
    return showError(error, "Could not cast your fishing line.");
  }
  fishingResult = data;
  try {
    await refreshOwnProfile();
    renderView();
  } catch (refreshError) {
    showError(refreshError, "Fish caught, but the balance could not refresh.");
  }
}

function renderFishingGame() {
  return `<section class="page-wrap game-page"><div class="page-heading-row"><div><div class="page-eyebrow">Games · by the water</div><h1 class="page-title">Fishing</h1><p class="page-description">Cast your line, see what you catch, and earn coins. Catches are awarded securely by the server.</p></div><button class="secondary-button" data-game="catalog">← All games</button></div>
    <div class="fishing-scene"><div class="fishing-sun">☀</div><div class="fishing-water">〰 〰 〰 〰 〰 〰 〰</div><div class="fishing-rod">🎣</div></div>
    ${fishingResult ? `<div class="fish-result"><span>🐟</span><strong>You caught a ${escapeHTML(fishingResult.fish)}!</strong><small>+${fishingResult.coins} coins · +${fishingResult.coins} XP</small></div>` : ""}
    <button class="primary-button fish-button" data-fish-cast>Cast your line · 🎣</button><p class="game-note">There’s a 10-second wait between casts. Rarer fish are worth more!</p></section>`;
}

function renderMemoryGame() {
  if (!memoryGame) {
    const icons = ["🦋", "🐠", "🌙", "🌸", "⭐", "🍀"];
    const cards = [...icons, ...icons].map((icon, index) => ({ icon, id: index, flipped: false }));
    for (let index = cards.length - 1; index > 0; index--) {
      const swap = Math.floor(Math.random() * (index + 1));
      [cards[index], cards[swap]] = [cards[swap], cards[index]];
    }
    memoryGame = { cards, moves: 0, lock: false };
  }
  return `<section class="page-wrap game-page"><div class="page-heading-row"><div><div class="page-eyebrow">Games · memory match</div><h1 class="page-title">Memory Match</h1><p class="page-description">Find every matching pair in as few moves as you can. Moves: ${memoryGame.moves}</p></div><div class="solitaire-actions"><button class="secondary-button" data-memory-restart>New game</button><button class="secondary-button" data-game="catalog">All games</button></div></div>
    ${memoryGame.cards.every((card) => card.matched) ? '<div class="application-tip"><strong>All matched!</strong> You finished in ' + memoryGame.moves + ' moves.</div>' : ""}
    <div class="memory-grid">${memoryGame.cards.map((card, index) => `<button class="memory-card ${card.flipped ? "flipped" : ""} ${card.matched ? "matched" : ""}" data-memory-card="${index}" aria-label="${card.flipped ? card.icon : "Hidden card"}">${card.flipped || card.matched ? card.icon : "✦"}</button>`).join("")}</div></section>`;
}

function startNewMemoryGame() {
  memoryGame = null;
  renderView();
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
  const extrasResult = await db.rpc("get_tycoon_extras");
  if (extrasResult.error) {
    if (isMissingDatabaseFeature(extrasResult.error) || ["PGRST202", "42883"].includes(extrasResult.error.code)) tycoonExtras = null;
    else showError(extrasResult.error, "Could not load Tycoon pets and rewards.");
  } else tycoonExtras = extrasResult.data;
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

async function buyTycoonPet(petId) {
  const { error } = await db.rpc("buy_tycoon_pet", { pet_key: petId });
  if (error) return showError(error, "Pet purchase could not be completed.");
  toast("Pet adopted and equipped! Its income boost is active.");
  try {
    await refreshOwnProfile();
    await loadTycoonStatus();
  } catch (refreshError) {
    showError(refreshError, "Pet purchased, but the display could not refresh.");
  }
}

async function equipTycoonPet(petId) {
  const { error } = await db.rpc("equip_tycoon_pet", { pet_key: petId });
  if (error) return showError(error, "Pet could not be equipped.");
  try {
    await loadTycoonStatus();
  } catch (refreshError) {
    showError(refreshError, "Pet equipped, but the display could not refresh.");
  }
}

async function claimVipDailyReward() {
  const { data, error } = await db.rpc("claim_vip_daily_reward");
  if (error) return showError(error, "VIP daily reward could not be claimed.");
  try {
    await refreshOwnProfile();
    await loadTycoonStatus();
    toast(`VIP reward claimed: ${data.coins.toLocaleString()} coins and ${data.gems} gems.`);
  } catch (refreshError) {
    showError(refreshError, "Reward claimed, but the display could not refresh.");
  }
}

function openTycoonPrestigeConfirmation() {
  if (!tycoonStatus || tycoonStatus.level < 100) return toast("Reach level 100 before prestiging.");
  if (tycoonExtras?.prestige_level >= 1000) return toast("Prestige is already at its maximum.");
  const nextLevel = (tycoonExtras?.prestige_level || 0) + 1;
  const modal = showModal("Prestige your Tycoon?", `<form id="tycoon-prestige-form">
    <p class="emergency-confirm-copy">Prestiging resets your level, XP, and four upgrade levels to zero. Your businesses, pets, and boss victories stay. Prestige ${nextLevel} adds a permanent 25% income multiplier.</p>
    <div class="form-field"><label for="tycoon-prestige-confirm">Type PRESTIGE to confirm</label><input id="tycoon-prestige-confirm" name="confirmation" autocomplete="off" required /></div>
    <div class="modal-footer"><button class="secondary-button" type="button" data-modal-cancel>Keep playing</button><button class="primary-button" type="submit">Prestige</button></div>
  </form>`, "Progress reset; permanent bonus earned");
  $("[data-modal-cancel]", modal).addEventListener("click", () => modal.close());
  $("#tycoon-prestige-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    if (new FormData(event.currentTarget).get("confirmation") !== "PRESTIGE") {
      return toast("Type PRESTIGE exactly to confirm.");
    }
    const { error } = await db.rpc("prestige_tycoon");
    if (error) return showError(error, "Prestige could not be completed.");
    modal.close();
    try {
      await refreshOwnProfile();
      await loadTycoonStatus();
      toast(`Prestige ${nextLevel} unlocked! Your permanent income multiplier increased.`);
    } catch (refreshError) {
      showError(refreshError, "Prestige completed, but the display could not refresh.");
    }
  });
}

async function refreshOwnProfile() {
  const { data, error } = await db.from("profiles")
    .select("id,username,avatar_url,rank,status,coins,gems")
    .eq("id", profile.id)
    .single();
  if (error) throw error;
  profile = { ...profile, ...data };
  const ownIndex = profiles.findIndex((person) => person.id === profile.id);
  if (ownIndex >= 0) profiles[ownIndex] = { ...profiles[ownIndex], ...profile };
  updateWallet();
}

function renderStaff() {
  if (staffTab === "Commands") {
    if (!canViewCommandReference()) return '<div class="empty-state">The command reference is available to Co-Founder and Founder ranks.</div>';
    return `<section class="command-reference"><div class="command-reference-heading"><div class="page-eyebrow">Co-Founder and Founder</div><h2>Staff command reference</h2><p>Use these in chat. Server-side rank checks still apply to every protected command.</p></div><div class="command-list">
    <div class="command-row"><code>/help</code><span>Show commands available to your rank.</span><small>Everyone</small></div>
    <div class="command-row"><code>/me &lt;action&gt;</code><span>Share an action in the chat.</span><small>Everyone</small></div>
    <div class="command-row"><code>/hi</code><span>Show a giant rank-styled greeting to everyone. Once every 24 hours.</span><small>Everyone</small></div>
    <div class="command-row"><code>/hi preview</code><span>Preview your greeting without using the cooldown.</span><small>Everyone</small></div>
    <div class="command-row"><code>/rankapp</code><span>Open the rank application form.</span><small>Everyone</small></div>
    <div class="command-row"><code>/pay member amount coins|gems</code><span>Transfer your own currency to a member.</span><small>Everyone</small></div>
    <div class="command-row"><code>/pay self 100 gems</code><span>Example self-gem grant. Co-Founder+ can use this command; the database validates the amount.</span><small>Co-Founder+</small></div>
    <div class="command-row"><code>/warn name reason</code><span>Record a warning.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/mute name 30m reason</code><span>Mute for 1 minute to 7 days; use m, h, or d.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/ban name 1d reason</code><span>Temporarily block access for up to 30 days.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/unmute name reason</code><span>Remove an active mute.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/unban name reason</code><span>Remove an active ban.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/lockchat</code><span>Pause or resume public chat. Staff can still use #staffchat.</span><small>Advisor+</small></div>
    <div class="command-row"><code>/staffnotice &lt;message&gt;</code><span>Post a staff notice to the current channel.</span><small>Moderator+</small></div>
    <div class="command-row"><code>/announce &lt;message&gt;</code><span>Post a community announcement.</span><small>Manager+</small></div>
  </div><div class="application-tip command-reference-note"><strong>Emergency controls</strong>Emergency lockdown and compromised-account disable are Founder-only actions in the Staff Room controls; they are not chat slash commands.</div></section>`;
  }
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
    const emergencyAction = isFounder() && emergencyControlReady && person.status === "active"
      && rankLevel(person.rank) < rankLevel(profile.rank)
      ? `<button class="danger-button" data-emergency-disable="${person.id}">Emergency disable</button>`
      : "";
    return `<article class="staff-card">${avatar(person)}<div class="staff-member-info"><strong>${escapeHTML(person.username)}</strong><small>${rankLabel(person.rank)} ${person.status !== "active" ? `· ${escapeHTML(person.status)}` : ""}</small></div><div class="staff-actions">${person.status === "active" ? ["warn", "mute", "ban", "terminate"].map((action) => `<button data-moderate="${action}" data-user="${person.id}">${action[0].toUpperCase()}${action.slice(1)}</button>`).join("") : ""}${emergencyAction}</div>${rankAssignment}</article>`;
  }).join("") : '<div class="empty-state">No members in this rank.</div>'}</div>`;
}

function renderStaffPage() {
  const pending = applications.filter((application) => application.status === "Pending").length;
  const staffTabs = ["Members", "Homie", "Right Hand Man", "GF", "VIP", "Moderator", "Admin", "Manager", "Advisor", "Co-Founder", "Founder", ...(canViewCommandReference() ? ["Commands"] : []), "Logs"];
  const emergencyControls = isFounder()
    ? emergencyControlReady
      ? '<button class="danger-button" data-enable-emergency>Emergency lockdown</button>'
      : '<small class="field-hint">Run supabase/security-emergency-controls.sql to enable emergency controls.</small>'
    : "";
  return `<section class="page-wrap"><div class="page-heading-row"><div><div class="page-eyebrow">Private · staff only</div><h1 class="page-title">Staff room</h1><p class="page-description">Look after the community and keep things welcoming.</p></div><div class="chat-head-actions">${chatControlReady && canLockChat() ? `<button class="${chatLocked ? "danger-button" : "secondary-button"}" data-toggle-chat-lock>${chatLocked ? "Resume public chat" : "Pause public chat"}</button>` : ""}${emergencyControls}<button class="secondary-button" data-open-view="applications">Applications ${pending ? `(${pending})` : ""} →</button></div></div>
    <div class="staff-warning"><strong>Staff note:</strong> Advisors assist the Founder. Moderation and rank permissions are enforced by Supabase policies and database functions. Only Founders can manually assign ranks.</div>
    <div class="staff-tabs">${staffTabs.map((tab) => `<button class="filter-chip ${staffTab === tab ? "active" : ""}" data-staff-tab="${tab}">${tab}</button>`).join("")}</div>
    ${renderStaff()}</section>`;
}

function bindViewEvents() {
  $("#message-form")?.addEventListener("submit", sendMessage);
  $("#message-input")?.addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      $("#message-form").requestSubmit();
    }
  });
  $("#emoji-button")?.addEventListener("click", () => {
    const input = $("#message-input");
    input.value += " 🙂";
    input.focus();
  });
  $$("[data-open-view]").forEach((button) => button.addEventListener("click", () => showView(button.dataset.openView)));
  $$("[data-open-staffchat]").forEach((button) => button.addEventListener("click", () => { void selectChannel("staffchat"); }));
  $("[data-toggle-chat-lock]")?.addEventListener("click", () => { void toggleChatLock(); });
  $("[data-enable-emergency]")?.addEventListener("click", openEmergencyLockdownForm);
  $("[data-emergency-unlock]")?.addEventListener("click", openEmergencyUnlockForm);
  $("#emergency-disable-form")?.addEventListener("submit", (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    void disableEmergencyMember(formData.get("target-user"), formData.get("reason"));
  });
  $$("[data-emergency-disable]").forEach((button) => button.addEventListener("click", () => {
    openEmergencyDisableForm(button.dataset.emergencyDisable);
  }));
  $$("[data-chat-action]").forEach((button) => button.addEventListener("click", async () => {
    if (button.dataset.chatAction === "invite") {
      try {
        await navigator.clipboard.writeText(window.location.href);
        toast("ChatPlace link copied. Anyone can sign up from it.");
      } catch (error) {
        showError(error, `Share this link: ${window.location.href}`);
      }
    } else if (button.dataset.chatAction === "rules") {
      await openCommunityRules();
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
  $$("[data-equip]").forEach((button) => button.addEventListener("click", () => equipShopItem(button.dataset.equip)));
  $("#advisor-cosmetics-form")?.addEventListener("submit", saveAdvisorCosmetics);
  $$("[data-tycoon-action]").forEach((button) => button.addEventListener("click", () => {
    if (button.dataset.tycoonAction === "fish") void catchFish();
    else void runTycoonAction(button.dataset.tycoonAction);
  }));
  $$("[data-pet-buy]").forEach((button) => button.addEventListener("click", () => { void buyTycoonPet(button.dataset.petBuy); }));
  $$("[data-pet-equip]").forEach((button) => button.addEventListener("click", () => { void equipTycoonPet(button.dataset.petEquip); }));
  $("[data-tycoon-vip]")?.addEventListener("click", () => { void claimVipDailyReward(); });
  $("[data-tycoon-prestige]")?.addEventListener("click", openTycoonPrestigeConfirmation);
  $("#attach-chat-image")?.addEventListener("click", () => $("#chat-media-upload").click());
  $("#remove-chat-image")?.addEventListener("click", () => { chatMediaFile = null; renderView(); });
  $("#cancel-reply")?.addEventListener("click", () => { replyTargetId = null; renderView(); $("#message-input")?.focus(); });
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
    } else if (button.dataset.game === "fishing" || button.dataset.game === "memory") {
      activeGame = button.dataset.game;
      if (activeGame === "memory") memoryGame = null;
      renderView();
    } else {
      activeGame = null;
      renderView();
    }
  }));
  $$("[data-fish-cast]").forEach((button) => button.addEventListener("click", () => void catchFish()));
  $$("[data-memory-card]").forEach((button) => button.addEventListener("click", () => {
    const card = memoryGame?.cards[Number(button.dataset.memoryCard)];
    if (!card || card.flipped || card.matched || memoryGame.lock) return;
    card.flipped = true;
    const flipped = memoryGame.cards.filter((entry) => entry.flipped);
    if (flipped.length === 2) {
      memoryGame.moves++;
      if (flipped[0].icon !== flipped[1].icon) {
        memoryGame.lock = true;
        const activeMemoryGame = memoryGame;
        renderView();
        window.setTimeout(() => {
          if (memoryGame !== activeMemoryGame) return;
          activeMemoryGame.cards.filter((entry) => entry.flipped && !entry.matched).forEach((entry) => { entry.flipped = false; });
          activeMemoryGame.lock = false;
          renderView();
        }, 750);
        return;
      }
      flipped.forEach((entry) => { entry.matched = true; entry.flipped = false; });
    }
    renderView();
  }));
  $$("[data-memory-restart]").forEach((button) => button.addEventListener("click", startNewMemoryGame));
  $$("[data-solitaire-action]").forEach((button) => button.addEventListener("click", () => playSolitaireAction(button.dataset.solitaireAction, button.dataset.pile)));
  $$("[data-solitaire-card]").forEach((button) => button.addEventListener("click", (event) => {
    event.stopPropagation();
    selectSolitaireCard(button.dataset.source, Number(button.dataset.index), Number(button.dataset.pile));
  }));
  $$("[data-solitaire-target]").forEach((target) => target.addEventListener("click", () => {
    if (solitaireSelection && moveSolitaireSelection(target.dataset.solitaireTarget, Number(target.dataset.pile))) renderView();
  }));
  $$("[data-friend-action]").forEach((button) => button.addEventListener("click", () => handleFriendAction(button.dataset.friendAction, button.dataset.user, button.dataset.request)));
  $$("[data-open-dm]").forEach((button) => button.addEventListener("click", () => openDirectMessage(button.dataset.openDm)));
  $$("[data-manage-rules]").forEach((button) => button.addEventListener("click", openCommunityRules));
  $("#messages-list")?.addEventListener("scroll", updateJumpButton);
  $("#jump-to-latest")?.addEventListener("click", () => scrollToLatest());
  $$("[data-link-submit]").forEach((button) => button.addEventListener("click", openLinkForm));
  $$("[data-link-review]").forEach((button) => button.addEventListener("click", () => reviewCommunityLink(button.dataset.linkReview, button.dataset.decision)));
  $$("[data-staff-tab]").forEach((button) => button.addEventListener("click", async () => {
    if (button.dataset.staffTab === "Commands" && !canViewCommandReference()) {
      return toast("The command reference is available to Co-Founder and Founder ranks.");
    }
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

function openEmergencyLockdownForm() {
  if (!isFounder() || !emergencyControlReady) return toast("Emergency controls are not available.");
  const modal = showModal("Enable emergency lockdown", `<form id="emergency-lock-form">
    <p class="emergency-confirm-copy">This immediately pauses normal member actions across ChatPlace. You can end lockdown from this page.</p>
    <div class="form-field"><label for="emergency-lock-reason">Reason (required)</label><textarea id="emergency-lock-reason" name="reason" maxlength="300" required placeholder="Briefly explain why lockdown is needed"></textarea></div>
    <div class="form-field"><label for="emergency-lock-confirm">Type LOCK to confirm</label><input id="emergency-lock-confirm" name="confirmation" autocomplete="off" required /></div>
    <div class="modal-footer"><button class="secondary-button" type="button" data-modal-cancel>Cancel</button><button class="danger-button" type="submit">Enable lockdown</button></div>
  </form>`, "Founder-only emergency action");
  $("[data-modal-cancel]", modal).addEventListener("click", () => modal.close());
  $("#emergency-lock-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    const reason = String(formData.get("reason") || "").trim();
    if (formData.get("confirmation") !== "LOCK") return toast("Type LOCK exactly to confirm.");
    if (!reason) return toast("Enter a reason before enabling lockdown.");
    const { data, error } = await db.rpc("set_emergency_lockdown", {
      lock_enabled: true,
      lock_reason: reason,
    });
    if (error) return showError(error, "Could not enable emergency lockdown.");
    modal.close();
    emergencyLocked = data === true;
    emergencyReason = reason;
    renderView();
    toast("Emergency lockdown enabled. Normal member actions are paused.");
  });
}

function openEmergencyUnlockForm() {
  if (!isFounder() || !emergencyControlReady) return toast("Emergency controls are not available.");
  const modal = showModal("End emergency lockdown", `<form id="emergency-unlock-form">
    <p class="emergency-confirm-copy">Normal member access will resume. Type UNLOCK to confirm.</p>
    <div class="form-field"><label for="emergency-unlock-confirm">Confirmation</label><input id="emergency-unlock-confirm" name="confirmation" autocomplete="off" required /></div>
    <div class="modal-footer"><button class="secondary-button" type="button" data-modal-cancel>Cancel</button><button class="primary-button" type="submit">End lockdown</button></div>
  </form>`, "Founder-only emergency action");
  $("[data-modal-cancel]", modal).addEventListener("click", () => modal.close());
  $("#emergency-unlock-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const formData = new FormData(event.currentTarget);
    if (formData.get("confirmation") !== "UNLOCK") return toast("Type UNLOCK exactly to confirm.");
    const { error } = await db.rpc("set_emergency_lockdown", {
      lock_enabled: false,
      lock_reason: null,
    });
    if (error) return showError(error, "Could not end emergency lockdown.");
    modal.close();
    emergencyLocked = false;
    window.location.reload();
  });
}

function openEmergencyDisableForm(userId) {
  if (!isFounder() || !emergencyControlReady) return toast("Emergency controls are not available.");
  const target = emergencyTargets.find((person) => person.id === userId)
    || profiles.find((person) => person.id === userId);
  if (!target || target.status !== "active" || rankLevel(target.rank) >= rankLevel(profile.rank)) {
    return toast("Choose an active lower-ranked account.");
  }
  const modal = showModal(`Disable ${escapeHTML(target.username)}?`, `<form id="emergency-disable-modal-form">
    <p class="emergency-confirm-copy">This immediately bans the account and records the action. It does not delete the account or its data.</p>
    <div class="form-field"><label for="emergency-disable-reason">Reason (required)</label><textarea id="emergency-disable-reason" name="reason" maxlength="250" required placeholder="Why access is being revoked"></textarea></div>
    <div class="modal-footer"><button class="secondary-button" type="button" data-modal-cancel>Cancel</button><button class="danger-button" type="submit">Disable account</button></div>
  </form>`, "Founder-only compromised account response");
  $("[data-modal-cancel]", modal).addEventListener("click", () => modal.close());
  $("#emergency-disable-modal-form", modal).addEventListener("submit", async (event) => {
    event.preventDefault();
    const reason = String(new FormData(event.currentTarget).get("reason") || "").trim();
    if (!reason) return toast("Enter a reason before disabling the account.");
    await disableEmergencyMember(userId, reason, modal);
  });
}

async function disableEmergencyMember(userId, reason, modal = null) {
  if (!isFounder() || !emergencyControlReady) return toast("Emergency controls are not available.");
  const { error } = await db.rpc("emergency_disable_member", {
    target_user_id: userId,
    action_reason: String(reason || "").trim(),
  });
  if (error) return showError(error, "Could not disable the account.");
  if (modal) modal.close();
  const { data, error: statusError } = await db.rpc("get_emergency_control_status");
  if (statusError) return showError(statusError, "Account disabled, but the emergency target list could not refresh.");
  emergencyTargets = data?.eligible_accounts || [];
  const target = profiles.find((person) => person.id === userId);
  if (target) target.status = "banned";
  renderView();
  toast("Account disabled and recorded in the emergency audit log.");
}

async function toggleChatLock() {
  if (!canLockChat()) return toast("Only Advisors and above can lock public chat.");
  if (!chatControlReady) return toast("Run supabase/community-update.sql to enable chat controls.");
  const { data, error } = await db.rpc("toggle_chat_lock");
  if (error) return showError(error, "Could not change the chat lock.");
  chatLocked = data === true;
  if (activeView === "chat" || activeView === "staff") renderView();
  toast(chatLocked
    ? "Public chat is paused. Staff can continue in #staffchat."
    : "Public chat is open again.");
}

async function sendMessage(event) {
  event.preventDefault();
  const input = $("#message-input");
  const content = input.value.trim();
  if (!content && !chatMediaFile) return;
  if (!messageExtensionsReady && (chatMediaFile || replyTargetId)) return toast("Run supabase/community-update.sql to enable attachments and replies.");
  if (content.startsWith("/")) {
    if (chatMediaFile || replyTargetId) return toast("Send the command without an attachment or reply.");
    input.value = "";
    return runCommand(content);
  }
  if (!canSendCurrentChannel()) return toast("Public chat is paused. Staff can continue in #staffchat.");
  const messageList = $("#messages-list");
  const previousScrollTop = messageList?.scrollTop || 0;
  const wasNearBottom = messageList && messageList.scrollHeight - messageList.scrollTop - messageList.clientHeight < 60;
  let imageUrl = null;
  let uploadedPath = null;
  if (chatMediaFile) {
    const extension = chatMediaFile.type.split("/")[1].replace("jpeg", "jpg");
    uploadedPath = `${profile.id}/${crypto.randomUUID()}.${extension}`;
    const { error: uploadError } = await db.storage.from("chat-media").upload(uploadedPath, chatMediaFile, {
      contentType: chatMediaFile.type, cacheControl: "3600",
    });
    if (uploadError) return showError(uploadError, "Could not upload this image or GIF.");
    imageUrl = uploadedPath;
  }
  const messagePayload = { channel: currentChannel, author_id: profile.id, content };
  if (messageExtensionsReady) Object.assign(messagePayload, { image_url: imageUrl, reply_to_id: replyTargetId });
  const sendResult = await db.from("messages").insert(messagePayload)
    .select(messageExtensionsReady
      ? "id,channel,author_id,content,created_at,reply_to_id,image_url"
      : "id,channel,author_id,content,created_at").single();
  const { data, error } = sendResult;
  if (error) {
    if (uploadedPath) {
      const { error: cleanupError } = await db.storage.from("chat-media").remove([uploadedPath]);
      if (cleanupError) console.warn("Unsent attachment cleanup failed.", cleanupError);
    }
    return showError(error, "Message was not sent.");
  }
  try {
    const added = appendMessage(data);
    const currentInput = $("#message-input");
    const draftAfterSend = currentInput?.value.trim() === content ? "" : (currentInput?.value || "");
    const composerChanged = Boolean(chatMediaFile || replyTargetId);
    chatMediaFile = null;
    replyTargetId = null;
    if ((added || composerChanged) && activeView === "chat") renderView();
    const refreshedInput = $("#message-input");
    if (refreshedInput) {
      refreshedInput.value = draftAfterSend;
      refreshedInput.focus();
    }
    if (wasNearBottom) scrollToLatest();
    else {
      $("#messages-list").scrollTop = previousScrollTop;
      updateJumpButton();
    }
  } catch (refreshError) {
    showError(refreshError, "Message sent, but the chat could not update.");
  }
}

async function runCommand(raw) {
  const command = raw.trim().split(/\s+/)[0].toLowerCase();
  const args = raw.trim().split(/\s+/).slice(1);
  if (command === "/help") {
    toast(isStaff()
      ? `Commands: /me, /hi [preview], /rankapp, /pay member amount coins|gems, ${canLockChat() ? "/lockchat, " : ""}/warn, /mute name 30m reason, /ban name 1d reason, /unmute, /unban, /staffnotice, /announce.`
      : "Commands: /me, /hi [preview], /rankapp, /pay member amount coins|gems.");
    return;
  }
  if (command === "/pay") return runPayCommand(raw.trim().slice(command.length).trim());
  if (command === "/lockchat") {
    if (args.length) return toast("Use /lockchat to toggle public chat.");
    if (!canLockChat()) return toast("Only Advisors and above can lock public chat.");
    return toggleChatLock();
  }
  if (command === "/hi") {
    if (!communityUpdateReady) return toast("Run supabase/community-update.sql to enable /hi.");
    if (args.length && args[0].toLowerCase() !== "preview") return toast("Use /hi or /hi preview.");
    if (args[0]?.toLowerCase() === "preview") {
      showHiAnnouncement({ username: profile.username, rank: profile.rank }, true);
      return;
    }
    const { data, error } = await db.rpc("send_hi");
    if (error) return showError(error, "Could not send your Hi announcement.");
    showHiAnnouncement(data);
    toast("Your Hi appeared for everyone. You can use /hi again in 24 hours.");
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
  if (!canSendCurrentChannel()) return toast("Messages are paused here. Staff can continue in #staffchat.");
  const { data, error } = await db.from("messages").insert({ channel: currentChannel, author_id: profile.id, content })
    .select("id,channel,author_id,content,created_at").single();
  if (error) return showError(error, "Command could not be posted.");
  if (appendMessage(data)) renderView();
  scrollToLatest();
}

async function runPayCommand(input) {
  const parsed = input.match(/^(.+)\s+(\d+)\s+(coins|gems)$/i);
  if (!parsed) return toast("Use /pay member amount coins|gems. Co-Founder+ can use /pay self amount gems.");
  const targetName = parsed[1].trim().replace(/^@/, "");
  const amount = Number(parsed[2]);
  const currency = parsed[3].toLowerCase();
  if (!Number.isSafeInteger(amount) || amount < 1 || amount > 1000000) {
    return toast("Payment amounts must be between 1 and 1,000,000.");
  }
  const target = targetName.toLowerCase() === "self"
    ? profile
    : profiles.find((person) => person.status === "active" && person.username.toLowerCase() === targetName.toLowerCase());
  if (!target) return toast("Couldn't find that active member. Use their exact username.");
  const { data, error } = await db.rpc("pay_currency", {
    target_user_id: target.id,
    currency,
    amount,
  });
  if (error) return showError(error, "Payment could not be completed.");
  const balanceUpdates = new Map([
    [data.actor_id, { coins: data.actor_coins, gems: data.actor_gems }],
  ]);
  if (data.recipient_id !== data.actor_id) {
    balanceUpdates.set(data.recipient_id, {
      coins: data.recipient_coins,
      gems: data.recipient_gems,
    });
  }
  profiles = profiles.map((person) => balanceUpdates.has(person.id)
    ? { ...person, ...balanceUpdates.get(person.id) }
    : person);
  if (balanceUpdates.has(profile.id)) profile = { ...profile, ...balanceUpdates.get(profile.id) };
  updateWallet();
  if (activeView === "chat") renderRightbar();
  else if (activeView === "leaderboard" || activeView === "shop") renderView();
  toast(data.self_grant
    ? `Added ${amount.toLocaleString()} gems to your balance.`
    : `Paid ${amount.toLocaleString()} ${currency} to ${target.username}.`);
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
  const rankOptions = ["Homie", "Right Hand Man", "GF", "VIP", "Moderator", "Admin", "Manager", "Advisor", "Co-Founder"]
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

async function saveAdvisorCosmetics(event) {
  event.preventDefault();
  if (rankLevel(profile.rank) < rankLevel("Advisor")) {
    return toast("Only Advisors and above can create custom cosmetics.");
  }
  const form = event.currentTarget;
  const formData = new FormData(form);
  const customTitle = String(formData.get("custom-title") || "").trim();
  if (customTitle.length > 32) return toast("Custom titles must be 32 characters or fewer.");
  const submit = $("button[type='submit']", form);
  submit.disabled = true;
  const titleColor = String(formData.get("title-color") || "");
  const effectId = String(formData.get("effect-id") || "none");
  const effectColor = String(formData.get("effect-color") || "");
  const { error } = await db.rpc("save_advisor_cosmetics", {
    title_text: customTitle || null,
    title_hex: titleColor || null,
    effect_name: effectId,
    effect_hex: effectColor,
  });
  if (error) {
    submit.disabled = false;
    return showError(error, "Could not save your custom cosmetics.");
  }
  advisorCustomCosmetics = [
    ...advisorCustomCosmetics.filter((item) => item.user_id !== profile.id),
    {
      user_id: profile.id,
      custom_title: customTitle || null,
      title_color: customTitle ? titleColor : null,
      effect_id: effectId,
      effect_color: effectColor,
    },
  ];
  renderView();
  try {
    await loadCommunity();
    renderView();
    toast("Your custom cosmetics have been saved.");
  } catch (refreshError) {
    showError(refreshError, "Custom cosmetics saved, but the shop could not refresh.");
  }
}

async function equipShopItem(itemId) {
  if (!cosmeticEquipReady) return toast("Run supabase/equip-shop-items.sql to enable cosmetic loadouts.");
  const { error: equipError } = await db.rpc("equip_shop_item", { item_id: itemId });
  if (equipError) return showError(equipError, "Could not equip this item.");
  const { data, error } = await db.from("inventory")
    .select("user_id,item_id,purchased_at,equipped")
    .eq("user_id", profile.id)
    .order("purchased_at", { ascending: false });
  if (error) return showError(error, "Item equipped, but your loadout could not refresh.");
  memberInventories = [
    ...memberInventories.filter((entry) => entry.user_id !== profile.id),
    ...data,
  ];
  inventory = data.map((entry) => entry.item_id);
  if (activeView === "chat") renderMessagesListInPlace();
  else renderView();
  toast("Your look has been updated.");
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
      .select("id,username,avatar_url,bio,rank,status,coins,gems,chat_background")
      .eq("id", userId)
      .single();
    if (result.error && ["42703", "PGRST204"].includes(result.error.code)) {
      result = await db.from("profiles")
        .select("id,username,avatar_url,bio,rank,status,coins,gems")
        .eq("id", userId)
        .single();
      if (result.error && ["42703", "PGRST204"].includes(result.error.code)) {
        bioAvailable = false;
        result = await db.from("profiles")
          .select("id,username,avatar_url,rank,status,coins,gems")
          .eq("id", userId)
          .single();
      }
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
      ? `<form id="bio-form"><div class="form-field"><label for="profile-bio">Your bio</label><textarea id="profile-bio" maxlength="280" placeholder="Tell everyone a little about yourself...">${escapeHTML(member.bio || "")}</textarea><small class="field-hint">Up to 280 characters. Visible to other members.</small></div><button class="secondary-button" type="submit">Save bio</button></form>${communityUpdateReady ? `<div class="form-field"><label for="chat-background">Chat background</label><select id="chat-background">${["default", "aurora", "sunset", "ocean", "forest"].map((background) => `<option value="${background}" ${member.chat_background === background ? "selected" : ""}>${background[0].toUpperCase()}${background.slice(1)}</option>`).join("")}</select><small class="field-hint">Only you see your selected background.</small></div><button class="secondary-button" id="save-chat-background" type="button">Save background</button>` : ""}`
      : '<p class="profile-bio">Run the updated community-interactions.sql migration to enable profile bios.</p>'
    : `<p class="profile-bio">${escapeHTML(member.bio || "No bio yet.")}</p>`;
  const relationship = friendships.find((item) =>
    (item.requester_id === profile.id && item.recipient_id === member.id)
    || (item.requester_id === member.id && item.recipient_id === profile.id));
  const friendAction = !friendsFeatureReady
    ? ""
    : !relationship
    ? `<button class="secondary-button" data-friend-action="send" data-user="${member.id}">Add friend</button>`
    : relationship.status === "accepted"
      ? `<button class="secondary-button" data-friend-action="remove" data-user="${member.id}">Remove friend</button>`
      : relationship.recipient_id === profile.id
        ? `<button class="secondary-button" data-friend-action="accept" data-request="${relationship.id}" data-user="${member.id}">Accept request</button><button class="secondary-button" data-friend-action="decline" data-request="${relationship.id}" data-user="${member.id}">Decline</button>`
        : `<span class="friend-pending">Request sent</span>`;
  const profileActions = isOwnProfile
    ? `<div class="profile-actions"><button class="secondary-button" id="change-username">Change username</button><button class="secondary-button" id="change-avatar">Change profile picture</button><button class="secondary-button" id="sign-out">Sign out</button></div>`
    : `<div class="profile-actions">${friendAction}${communityUpdateReady ? `<button class="secondary-button" id="profile-message" data-open-dm="${member.id}">Private message</button>` : ""}</div>`;
  const modal = showModal(
    isOwnProfile ? "Your profile" : `${escapeHTML(member.username)}'s profile`,
    `<div class="profile-panel">${avatar(member)}<div class="application-person"><strong>${escapeHTML(member.username)}</strong><small>${rankLabel(member.rank)}</small></div></div>${bioSection}${profileActions}`
  );
  $$("[data-friend-action]", modal).forEach((button) => button.addEventListener("click", () => handleFriendAction(button.dataset.friendAction, button.dataset.user, button.dataset.request)));
  $("#profile-message", modal)?.addEventListener("click", () => { modal.close(); void openDirectMessage(member.id); });
  if (!isOwnProfile) return modal;
  $("#bio-form", modal)?.addEventListener("submit", async (event) => {
    event.preventDefault();
    const bio = $("#profile-bio", modal).value.trim();
    const { data, error } = await db.from("profiles").update({ bio })
      .eq("id", profile.id)
      .select("id,username,avatar_url,bio,rank,status,coins,gems")
      .single();
    if (error) return showError(error, "Could not save your bio.");
    profile = { ...profile, ...data };
    const ownIndex = profiles.findIndex((person) => person.id === profile.id);
    if (ownIndex >= 0) profiles[ownIndex] = { ...profiles[ownIndex], ...profile };
    modal.close();
    if (activeView === "chat") renderView();
    toast("Bio saved.");
  });
  $("#change-username", modal).addEventListener("click", () => { modal.close(); openUsernameForm(); });
  $("#change-avatar", modal).addEventListener("click", () => { modal.close(); $("#avatar-upload").click(); });
  $("#sign-out", modal).addEventListener("click", logout);
  $("#save-chat-background", modal)?.addEventListener("click", async () => {
    const chat_background = $("#chat-background", modal).value;
    const { data, error } = await db.from("profiles").update({ chat_background })
      .eq("id", profile.id).select("id,chat_background").single();
    if (error) return showError(error, "Could not save your chat background.");
    profile = { ...profile, ...data };
    const profileIndex = profiles.findIndex((person) => person.id === profile.id);
    if (profileIndex >= 0) profiles[profileIndex] = { ...profiles[profileIndex], ...profile };
    modal.close();
    if (activeView === "chat") renderView();
    toast("Chat background saved.");
  });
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
  $("#chat-media-upload").addEventListener("change", (event) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(file.type)) return toast("Choose a JPG, PNG, WebP, or GIF image.");
    if (file.size > 5 * 1024 * 1024) return toast("Chat images and GIFs must be smaller than 5 MB.");
    chatMediaFile = file;
    renderView();
    $("#message-input")?.focus();
  });
  $("#wallet-open").addEventListener("click", () => showView("shop"));
  $("#search-input").addEventListener("input", () => { if (activeView === "chat") renderMessagesListInPlace(); });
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
    .eq("id", profile.id).select("id,username,avatar_url,rank,status,coins,gems").single();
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
  if (channel === "staffchat" && !isStaff()) return toast("The staff channel is only available to staff.");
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
