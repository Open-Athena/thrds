import {
  OrphanedRepliesError,
  THRDS_HASH,
  contentKey,
  isRich,
  msgHash,
  sync,
  toMsg
} from "./chunk-OY4HFIJO.js";
import {
  hash53Bytes
} from "./chunk-3ZH5IQC7.js";

// src/slack-methods.ts
var GET_METHODS = /* @__PURE__ */ new Set([
  "admin.analytics.channels.activity",
  "admin.analytics.channels.metadata",
  "admin.analytics.getFile",
  "admin.analytics.members.activity",
  "admin.analytics.members.metadata",
  "admin.analytics.messages.activity",
  "admin.analytics.messages.metadata",
  "admin.analytics.slackbot.skills",
  "admin.analytics.slackbot.tools",
  "admin.apps.approved.list",
  "admin.apps.requests.list",
  "admin.apps.restricted.list",
  "admin.barriers.list",
  "admin.conversations.bulkSetExcludeFromSlackAi",
  "admin.conversations.restrictAccess.addGroup",
  "admin.conversations.restrictAccess.listGroups",
  "admin.conversations.restrictAccess.removeGroup",
  "admin.emoji.add",
  "admin.emoji.addAlias",
  "admin.emoji.list",
  "admin.emoji.remove",
  "admin.emoji.rename",
  "admin.roles.listAssignments",
  "admin.teams.admins.list",
  "admin.teams.owners.list",
  "admin.teams.settings.setDefaultChannels",
  "admin.teams.settings.setIcon",
  "admin.users.getExpiration",
  "auth.revoke",
  "bots.info",
  "chat.getPermalink",
  "conversations.declineSharedInvite",
  "conversations.history",
  "conversations.info",
  "conversations.list",
  "conversations.members",
  "conversations.replies",
  "dnd.info",
  "dnd.teamInfo",
  "emoji.list",
  "files.info",
  "files.list",
  "files.remote.info",
  "files.remote.list",
  "files.remote.share",
  "migration.exchange",
  "pins.list",
  "reactions.get",
  "reactions.list",
  "reminders.info",
  "reminders.list",
  "rtm.connect",
  "rtm.start",
  "search.all",
  "search.files",
  "search.messages",
  "stars.list",
  "team.accessLogs",
  "team.billableInfo",
  "team.externalTeams.list",
  "team.info",
  "team.integrationLogs",
  "team.profile.get",
  "usergroups.list",
  "usergroups.users.list",
  "users.conversations",
  "users.deletePhoto",
  "users.getPresence",
  "users.identity",
  "users.info",
  "users.list",
  "users.lookupByEmail",
  "users.profile.get"
]);
var JSON_METHODS = /* @__PURE__ */ new Set([
  "admin.apps.approve",
  "admin.apps.clearResolution",
  "admin.apps.config.lookup",
  "admin.apps.config.set",
  "admin.apps.mcp.servers.list",
  "admin.apps.mcp.servers.permissions.list",
  "admin.apps.mcp.servers.permissions.set",
  "admin.apps.permissions.add",
  "admin.apps.permissions.list",
  "admin.apps.permissions.remove",
  "admin.apps.permissions.set",
  "admin.apps.requests.cancel",
  "admin.apps.restrict",
  "admin.apps.uninstall",
  "admin.audit.anomaly.allow.getItem",
  "admin.audit.anomaly.allow.updateItem",
  "admin.auth.policy.assignEntities",
  "admin.auth.policy.getEntities",
  "admin.auth.policy.removeEntities",
  "admin.conversations.archive",
  "admin.conversations.convertToPrivate",
  "admin.conversations.convertToPublic",
  "admin.conversations.create",
  "admin.conversations.createForObjects",
  "admin.conversations.delete",
  "admin.conversations.disconnectShared",
  "admin.conversations.getConversationPrefs",
  "admin.conversations.getCustomRetention",
  "admin.conversations.getTeams",
  "admin.conversations.invite",
  "admin.conversations.kick",
  "admin.conversations.linkObjects",
  "admin.conversations.removeCustomRetention",
  "admin.conversations.rename",
  "admin.conversations.search",
  "admin.conversations.setConversationPrefs",
  "admin.conversations.setCustomRetention",
  "admin.conversations.setTeams",
  "admin.conversations.unarchive",
  "admin.conversations.unlinkObjects",
  "admin.functions.list",
  "admin.functions.permissions.lookup",
  "admin.functions.permissions.set",
  "admin.inviteRequests.approve",
  "admin.inviteRequests.approved.list",
  "admin.inviteRequests.denied.list",
  "admin.inviteRequests.deny",
  "admin.inviteRequests.list",
  "admin.roles.addAssignments",
  "admin.roles.removeAssignments",
  "admin.slackbot.skills.list",
  "admin.slackbot.skills.publish",
  "admin.slackbot.skills.setAutoEnabled",
  "admin.slackbot.skills.unpublish",
  "admin.teams.create",
  "admin.teams.list",
  "admin.teams.settings.info",
  "admin.teams.settings.setDescription",
  "admin.teams.settings.setDiscoverability",
  "admin.teams.settings.setName",
  "admin.usergroups.addChannels",
  "admin.usergroups.addTeams",
  "admin.usergroups.addUsers",
  "admin.usergroups.create",
  "admin.usergroups.fetch",
  "admin.usergroups.listChannels",
  "admin.usergroups.removeChannels",
  "admin.usergroups.removeTeams",
  "admin.usergroups.removeUsers",
  "admin.usergroups.update",
  "admin.usergroups.uploadUsers",
  "admin.users.access.pause",
  "admin.users.access.resume",
  "admin.users.assign",
  "admin.users.deactivate",
  "admin.users.invite",
  "admin.users.list",
  "admin.users.remove",
  "admin.users.session.clearSettings",
  "admin.users.session.getSettings",
  "admin.users.session.invalidate",
  "admin.users.session.list",
  "admin.users.session.reset",
  "admin.users.session.resetBulk",
  "admin.users.session.setSettings",
  "admin.users.setAdmin",
  "admin.users.setExpiration",
  "admin.users.setOwner",
  "admin.users.setRegular",
  "admin.workflows.collaborators.add",
  "admin.workflows.collaborators.remove",
  "admin.workflows.permissions.lookup",
  "admin.workflows.search",
  "admin.workflows.triggers.types.permissions.lookup",
  "admin.workflows.triggers.types.permissions.set",
  "admin.workflows.unpublish",
  "agents.conversations.archive",
  "agents.conversations.create",
  "agents.conversations.getCanvas",
  "agents.conversations.listViews",
  "agents.conversations.removeView",
  "agents.conversations.setCanvasContent",
  "agents.conversations.setCommands",
  "agents.conversations.setProperties",
  "agents.conversations.setView",
  "agents.sessions.rename",
  "agents.sessions.setStatus",
  "api.test",
  "apps.auth.external.delete",
  "apps.auth.external.get",
  "apps.connectManager",
  "apps.connections.open",
  "apps.datastore.bulkDelete",
  "apps.datastore.bulkGet",
  "apps.datastore.bulkPut",
  "apps.datastore.count",
  "apps.datastore.delete",
  "apps.datastore.get",
  "apps.datastore.put",
  "apps.datastore.query",
  "apps.datastore.update",
  "apps.disconnectManager",
  "apps.event.authorizations.list",
  "apps.icon.set",
  "apps.managed.permissions.set",
  "apps.managed.teamAccess.revoke",
  "apps.managedInstall",
  "apps.manifest.create",
  "apps.manifest.delete",
  "apps.manifest.export",
  "apps.manifest.update",
  "apps.manifest.validate",
  "apps.user.connection.bulkUpdate",
  "apps.user.connection.requestAuth",
  "apps.user.connection.update",
  "assistant.search.context",
  "assistant.search.info",
  "assistant.threads.setStatus",
  "assistant.threads.setSuggestedPrompts",
  "assistant.threads.setTitle",
  "auth.test",
  "blocks.validate",
  "bookmarks.add",
  "bookmarks.edit",
  "bookmarks.list",
  "bookmarks.remove",
  "calls.add",
  "calls.end",
  "calls.info",
  "calls.participants.add",
  "calls.participants.remove",
  "calls.update",
  "canvases.access.delete",
  "canvases.access.set",
  "canvases.create",
  "canvases.delete",
  "canvases.edit",
  "canvases.getContent",
  "canvases.sections.lookup",
  "chat.appendStream",
  "chat.delete",
  "chat.deleteScheduledMessage",
  "chat.meMessage",
  "chat.postEphemeral",
  "chat.postMessage",
  "chat.scheduleMessage",
  "chat.scheduledMessages.list",
  "chat.startStream",
  "chat.stopStream",
  "chat.unfurl",
  "chat.update",
  "conversations.acceptSharedInvite",
  "conversations.approveSharedInvite",
  "conversations.archive",
  "conversations.canvases.create",
  "conversations.close",
  "conversations.create",
  "conversations.invite",
  "conversations.inviteShared",
  "conversations.join",
  "conversations.kick",
  "conversations.leave",
  "conversations.listConnectInvites",
  "conversations.mark",
  "conversations.open",
  "conversations.rename",
  "conversations.requestSharedInvite.approve",
  "conversations.requestSharedInvite.deny",
  "conversations.requestSharedInvite.list",
  "conversations.setPurpose",
  "conversations.setTopic",
  "conversations.unarchive",
  "dialog.open",
  "dnd.endDnd",
  "dnd.endSnooze",
  "dnd.setSnooze",
  "entity.acknowledgeCommentAction",
  "entity.presentComments",
  "entity.presentDetails",
  "files.comments.delete",
  "files.completeUploadExternal",
  "files.delete",
  "files.revokePublicURL",
  "files.sharedPublicURL",
  "functions.completeError",
  "functions.completeSuccess",
  "functions.distributions.permissions.add",
  "functions.distributions.permissions.list",
  "functions.distributions.permissions.remove",
  "functions.distributions.permissions.set",
  "functions.workflows.steps.list",
  "functions.workflows.steps.responses.export",
  "pins.add",
  "pins.remove",
  "reactions.add",
  "reactions.remove",
  "reminders.add",
  "reminders.complete",
  "reminders.delete",
  "slackLists.access.delete",
  "slackLists.access.set",
  "slackLists.create",
  "slackLists.download.get",
  "slackLists.download.start",
  "slackLists.items.create",
  "slackLists.items.delete",
  "slackLists.items.deleteMultiple",
  "slackLists.items.info",
  "slackLists.items.list",
  "slackLists.items.update",
  "slackLists.update",
  "slackbot.skillSets.create",
  "slackbot.skillSets.delete",
  "slackbot.skillSets.info",
  "slackbot.skillSets.items.add",
  "slackbot.skillSets.items.remove",
  "slackbot.skillSets.library.add",
  "slackbot.skillSets.library.remove",
  "slackbot.skillSets.list",
  "slackbot.skillSets.update",
  "slackbot.skills.create",
  "slackbot.skills.delete",
  "slackbot.skills.info",
  "slackbot.skills.library.add",
  "slackbot.skills.library.remove",
  "slackbot.skills.list",
  "slackbot.skills.update",
  "stars.add",
  "stars.remove",
  "todos.create",
  "todos.list",
  "todos.update",
  "usergroups.create",
  "usergroups.disable",
  "usergroups.enable",
  "usergroups.update",
  "usergroups.users.update",
  "users.discoverableContacts.lookup",
  "users.profile.set",
  "users.setActive",
  "users.setPresence",
  "views.open",
  "views.publish",
  "views.push",
  "views.update",
  "workflows.featured.add",
  "workflows.featured.list",
  "workflows.featured.remove",
  "workflows.featured.set",
  "workflows.triggers.permissions.add",
  "workflows.triggers.permissions.list",
  "workflows.triggers.permissions.remove",
  "workflows.triggers.permissions.set"
]);

// src/api.ts
var SLACK_API = "https://slack.com/api";
var SAFE_CODE = /^[a-z0-9_.]{1,64}$/;
var SlackApiError = class extends Error {
  constructor(method, code, status, response, retryAfterS2, kind, options) {
    super(`${method}: ${SAFE_CODE.test(code) ? code : "unknown_error"}`, options);
    this.method = method;
    this.code = code;
    this.status = status;
    this.response = response;
    this.retryAfterS = retryAfterS2;
    this.name = "SlackApiError";
    this.kind = kind ?? (code === "timeout" ? "timeout" : code.startsWith("http_") || code === "invalid_json" ? "http" : "slack");
    const sent = response?.["error"];
    if (typeof sent === "string" && SAFE_CODE.test(sent)) this.slackCode = sent;
  }
  method;
  code;
  status;
  response;
  retryAfterS;
  kind;
  /** The code Slack itself sent (absent for synthesized ones like `http_502`), only if it looks like a Slack code. */
  slackCode;
  /**
   * Whether the failure means the request certainly did nothing: Slack refused it (`ok:false`, a 429) or rejected it
   * with a 4xx. False for timeouts, 5xx, transport errors and unparseable replies, after which a write may have landed.
   */
  get definite() {
    return this.kind === "slack" || this.kind === "http" && this.status >= 400 && this.status < 500;
  }
};
var NON_IDEMPOTENT = /* @__PURE__ */ new Set([
  "chat.postMessage",
  "chat.postEphemeral",
  "chat.scheduleMessage",
  "chat.meMessage",
  "files.completeUploadExternal",
  "files.upload",
  "conversations.create",
  "usergroups.create"
]);
function encodingOf(method, options = {}) {
  if (options.get) return "get";
  if (options.form !== void 0) return options.form ? "form" : "json";
  if (options.get === void 0 && GET_METHODS.has(method)) return "get";
  return JSON_METHODS.has(method) ? "json" : "form";
}
var defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function retryAfterS(headers) {
  const raw = headers.get("Retry-After");
  const s = raw === null ? NaN : Number(raw);
  return Number.isFinite(s) && s >= 0 ? s : void 0;
}
function encodeQuery(body) {
  const params = new URLSearchParams();
  for (const [k, v] of Object.entries(body)) {
    if (v === void 0 || v === null) continue;
    params.set(k, typeof v === "object" ? JSON.stringify(v) : String(v));
  }
  return params.toString();
}
async function slackCall(token, method, body = {}, options = {}) {
  const {
    fetch: fetchImpl = globalThis.fetch,
    retries = 3,
    retryServerErrors = false,
    timeoutMs = 3e4,
    maxRetryWaitMs,
    deadlineMs,
    beforeCall,
    baseUrl = SLACK_API,
    headers: extraHeaders,
    sleep: sleep2 = defaultSleep,
    now = Date.now,
    onRetry
  } = options;
  const encoding = encodingOf(method, options);
  if (options.token !== void 0) token = options.token;
  const repeatable = !NON_IDEMPOTENT.has(method);
  const start = now();
  await beforeCall?.(method, body);
  for (let attempt = 0; ; attempt++) {
    const retry = async (reason, waitMs) => {
      if (attempt >= retries) return false;
      if (maxRetryWaitMs !== void 0 && waitMs > maxRetryWaitMs) return false;
      if (deadlineMs !== void 0 && now() - start + waitMs > deadlineMs) return false;
      onRetry?.({ method, attempt: attempt + 1, waitMs, reason });
      await sleep2(waitMs);
      return true;
    };
    let url = `${baseUrl}/${method}`;
    const headers = { Authorization: `Bearer ${token}`, ...extraHeaders };
    let payload;
    if (encoding === "get") {
      const q = encodeQuery(body);
      if (q) url = `${url}?${q}`;
    } else if (encoding === "form") {
      headers["Content-Type"] = "application/x-www-form-urlencoded";
      payload = encodeQuery(body);
    } else {
      headers["Content-Type"] = "application/json; charset=utf-8";
      payload = JSON.stringify(body);
    }
    let response;
    try {
      response = await fetchImpl(url, {
        method: encoding === "get" ? "GET" : "POST",
        headers,
        body: payload,
        ...timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {}
      });
    } catch (e) {
      const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
      if (timedOut && retryServerErrors && repeatable && await retry("timeout", 1e3 * 2 ** attempt)) continue;
      if (timedOut) throw new SlackApiError(method, "timeout", 0);
      throw new SlackApiError(method, "transport_error", 0, void 0, void 0, "transport", { cause: e });
    }
    if (response.status === 429) {
      const after = retryAfterS(response.headers);
      if (await retry("http_429", (after ?? 1) * 1e3)) continue;
      throw new SlackApiError(method, "ratelimited", 429, void 0, after);
    }
    if (response.status >= 500 && retryServerErrors && repeatable && await retry("server_error", 1e3 * 2 ** attempt)) continue;
    const text = await response.text();
    if (!response.ok) throw new SlackApiError(method, `http_${response.status}`, response.status);
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new SlackApiError(method, "invalid_json", response.status);
    }
    if (json["ok"] !== true) {
      const code = typeof json["error"] === "string" ? json["error"] : "unknown_error";
      if (code === "ratelimited") {
        const after = retryAfterS(response.headers);
        if (await retry("ratelimited", after !== void 0 ? after * 1e3 : 3e4 * (attempt + 1))) continue;
        throw new SlackApiError(method, code, response.status, json, after);
      }
      throw new SlackApiError(method, code, response.status, json);
    }
    return { json, headers: response.headers };
  }
}
async function slackApi(token, method, body = {}, options = {}) {
  return (await slackCall(token, method, body, options)).json;
}
async function* paginate(call, key) {
  let cursor;
  do {
    const page = await call(cursor);
    for (const item of page[key] ?? []) yield item;
    const next = page["response_metadata"]?.next_cursor;
    cursor = next ? next : void 0;
  } while (cursor !== void 0);
}
async function collect(items) {
  const out = [];
  for await (const item of items) out.push(item);
  return out;
}

// src/linked.ts
var defaultBullet = (section, url) => `- [**${section.title}**](${url}) \u2014 ${section.summary}`;
function splitBody(body, limit) {
  if (body.length <= limit) return [body];
  const paragraphs = body.split("\n\n");
  const messages = [];
  let current = "";
  for (const para of paragraphs) {
    const candidate = current ? `${current}

${para}` : para;
    if (candidate.length > limit) {
      if (current) messages.push(current);
      if (para.length > limit) {
        const lines = para.split("\n");
        current = "";
        for (const line of lines) {
          const c = current ? `${current}
${line}` : line;
          if (c.length > limit) {
            if (current) messages.push(current);
            current = line;
          } else {
            current = c;
          }
        }
      } else {
        current = para;
      }
    } else {
      current = candidate;
    }
  }
  if (current) messages.push(current);
  return messages;
}
function buildDetailMessages(sections, limit) {
  const messages = [];
  const sectionStarts = {};
  for (let i = 0; i < sections.length; i++) {
    sectionStarts[i] = messages.length;
    const parts = splitBody(sections[i].body, limit);
    messages.push(...parts);
  }
  return [messages, sectionStarts];
}
function buildSummaryMessages(linked, sectionUrls, limit, bulletFn = defaultBullet) {
  const bullets = linked.sections.map((s, i) => bulletFn(s, sectionUrls[i]));
  const messages = [];
  let current = linked.summaryPrefix;
  for (const bullet of bullets) {
    const candidate = current ? `${current}
${bullet}` : bullet;
    if (candidate.length > limit) {
      if (current) messages.push(current);
      current = bullet;
    } else {
      current = candidate;
    }
  }
  if (linked.summarySuffix) {
    const candidate = current ? `${current}
${linked.summarySuffix}` : linked.summarySuffix;
    if (candidate.length > limit) {
      if (current) messages.push(current);
      current = linked.summarySuffix;
    } else {
      current = candidate;
    }
  }
  if (current) messages.push(current);
  return messages;
}

// src/slack.ts
var SLACK_MESSAGE_LIMIT = 4e3;
var SLACK_SECTION_LIMIT = 3e3;
var SLACK_BLOCKS_LIMIT = 50;
var codePoints = (s) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};
var utf8Length = (cp) => cp < 128 ? 1 : cp < 2048 ? 2 : cp < 65536 ? 3 : 4;
var utf8Bytes = (s) => {
  let n = 0;
  for (const c of s) n += utf8Length(c.codePointAt(0));
  return n;
};
function sectionBlocks(text, options = {}) {
  const chunks = [];
  const pack = (piece, sep, out) => {
    const last = out.length - 1;
    if (last >= 0 && codePoints(out[last]) + sep.length + codePoints(piece) <= SLACK_SECTION_LIMIT) out[last] += sep + piece;
    else out.push(piece);
  };
  for (const para of text.split("\n\n")) {
    const n = codePoints(para);
    if (n <= SLACK_SECTION_LIMIT) {
      pack(para, "\n\n", chunks);
      continue;
    }
    if (!options.lines) {
      throw new Error(`Message body has a paragraph over Slack's ${SLACK_SECTION_LIMIT}-char section limit (${n} chars); break it with a blank line or shorten it`);
    }
    const lines = [];
    for (const line of para.split("\n")) {
      const m = codePoints(line);
      if (m > SLACK_SECTION_LIMIT) throw new Error(`Message body has a line over Slack's ${SLACK_SECTION_LIMIT}-char section limit (${m} chars)`);
      pack(line, "\n", lines);
    }
    chunks.push(...lines);
  }
  return chunks.map((c) => ({ type: "section", text: { type: "mrkdwn", text: c } }));
}
var storedLength = (cp) => cp === 38 ? 5 : utf8Length(cp);
var storedBytes = (s) => {
  let n = 0;
  for (const c of s) n += storedLength(c.codePointAt(0));
  return n;
};
function fallbackText(wire) {
  if (storedBytes(wire) <= SLACK_MESSAGE_LIMIT) return wire;
  const room = SLACK_MESSAGE_LIMIT - storedBytes("\u2026");
  let head = "";
  let n = 0;
  for (const c of wire) {
    n += storedLength(c.codePointAt(0));
    if (n > room) break;
    head += c;
  }
  const cut = head.lastIndexOf("\n");
  if (cut > 0) return head.slice(0, cut) + "\n\u2026";
  return head + "\u2026";
}
var USERNAME_MAX = 80;
var slackBullet = (section, url) => `- <${url}|*${section.title}*> \u2014 ${section.summary}`;
var DETAIL_URL_PLACEHOLDER = "x".repeat(130);
var USER_TTL_MS = 60 * 60 * 1e3;
var NOT_FOUND_TTL_MS = 60 * 1e3;
var MAX_CACHED_USERS = 1e4;
var CHANNEL_TTL_MS = 60 * 60 * 1e3;
function webClientTransport(client) {
  return async (_token, method, body) => {
    let json;
    try {
      json = await client.apiCall(method, body);
    } catch (e) {
      const data = e.data;
      const code = typeof data?.["error"] === "string" ? data["error"] : "unknown_error";
      throw new SlackApiError(method, code, 200, data, void 0, data ? "slack" : "transport", { cause: e });
    }
    if (json["ok"] !== true) {
      throw new SlackApiError(method, typeof json["error"] === "string" ? json["error"] : "unknown_error", 200, json);
    }
    const scopes = json["response_metadata"]?.scopes ?? [];
    return { json, headers: new Headers({ "x-oauth-scopes": scopes.join(",") }) };
  };
}
var FilesNotAttachedError = class extends Error {
  constructor(ts, options) {
    super(`posted ${ts}, but attaching its files failed`, options);
    this.ts = ts;
    this.name = "FilesNotAttachedError";
  }
  ts;
};
var CustomSenderFilesError = class extends Error {
  constructor(override, ts) {
    super(
      `Slack won't attach files to ${ts === void 0 ? "a message" : `message ${ts}`} with a sender override${override === void 0 ? "" : ` (${override})`}: chat.update returns ok, but the message shows no files. Post it without \`username\` / \`iconEmoji\` / \`iconUrl\``
    );
    this.override = override;
    this.ts = ts;
    this.name = "CustomSenderFilesError";
  }
  override;
  ts;
};
function assertFilesAttachable(sender, target) {
  const override = sender.username !== void 0 ? `username "${sender.username}"` : sender.iconEmoji !== void 0 ? `icon_emoji "${sender.iconEmoji}"` : sender.iconUrl !== void 0 ? "icon_url" : void 0;
  if (override !== void 0) throw new CustomSenderFilesError(override);
  if (target?.subtype === "bot_message") {
    throw new CustomSenderFilesError(target.username === void 0 ? void 0 : `username "${target.username}"`, target.id);
  }
}
function senderOverrides(msg, client) {
  return {
    username: msg.username ?? client.username,
    iconUrl: msg.iconUrl ?? client.iconUrl,
    iconEmoji: msg.iconEmoji ?? client.iconEmoji
  };
}
var FileNotProcessedError = class extends Error {
  constructor(fileId, waitedMs, deleted, uploads = 1) {
    const which = uploads === 1 ? "it" : `all ${uploads} uploads`;
    super(`Slack hadn't processed file ${fileId} after ${waitedMs / 1e3} s${deleted ? ` (deleted ${which})` : ""}`);
    this.fileId = fileId;
    this.waitedMs = waitedMs;
    this.deleted = deleted;
    this.uploads = uploads;
    this.name = "FileNotProcessedError";
  }
  fileId;
  waitedMs;
  deleted;
  uploads;
};
var FileSwapError = class extends Error {
  constructor(fileIds, deleted, options) {
    const what = fileIds.length === 1 ? `file ${fileIds[0]}` : `files ${fileIds.join(", ")}`;
    const fate = deleted ? `deleted the upload${fileIds.length === 1 ? "" : "s"}` : `kept the upload${fileIds.length === 1 ? "" : "s"}: the write may have landed`;
    super(`attaching ${what} failed (${fate})`, options);
    this.fileIds = fileIds;
    this.deleted = deleted;
    this.name = "FileSwapError";
  }
  fileIds;
  deleted;
  /** The first (for a single-file swap, the only) upload. */
  get fileId() {
    return this.fileIds[0];
  }
};
var FILE_HASHES = "thrds_files";
function isProcessed(file) {
  const mimetype = file["mimetype"];
  if (typeof mimetype !== "string" || !mimetype) return false;
  return !mimetype.startsWith("image/") || Object.keys(file).some((k) => /^thumb_\d+$/.test(k));
}
function isUploadStream(data) {
  return typeof data === "object" && !(data instanceof Uint8Array) && !(data instanceof ArrayBuffer) && !(data instanceof Blob);
}
var UploadLengthError = class extends Error {
  constructor(length, yielded, over) {
    super(`upload: the stream yielded ${over ? `more than ${length}` : yielded} bytes${over ? "" : `, not its length ${length}`}`);
    this.length = length;
    this.yielded = yielded;
    this.over = over;
    this.name = "UploadLengthError";
  }
  length;
  yielded;
  over;
};
function exactLength(length, onMismatch) {
  let yielded = 0;
  const fail = (controller, e) => {
    onMismatch(e);
    controller.error(e);
  };
  return new TransformStream({
    transform(chunk, controller) {
      yielded += chunk.byteLength;
      if (yielded > length) fail(controller, new UploadLengthError(length, yielded, true));
      else controller.enqueue(chunk);
    },
    flush(controller) {
      if (yielded !== length) fail(controller, new UploadLengthError(length, yielded, false));
    }
  });
}
function fixedLengthBody(stream, length) {
  const FixedLength = globalThis.FixedLengthStream;
  if (FixedLength !== void 0) return { body: stream.pipeThrough(new FixedLength(length)) };
  return { body: stream, headers: { "Content-Length": String(length) }, duplex: "half" };
}
async function toBytes(data) {
  if (typeof data === "string") return new TextEncoder().encode(data);
  if (data instanceof Blob) return new Uint8Array(await data.arrayBuffer());
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return data;
}
function definitelyNotAttached(e) {
  if (e instanceof SlackApiError) return e.definite;
  if (e instanceof CustomSenderFilesError) return true;
  if (e instanceof FilesNotAttachedError) return definitelyNotAttached(e.cause);
  return false;
}
async function pool(items, concurrency, run) {
  const failures = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length && failures.length === 0) {
      const i = next++;
      try {
        await run(items[i], i);
      } catch (e) {
        failures.push(e);
      }
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(concurrency, items.length)) }, worker));
  return failures;
}
async function swapFiles(client, previous, desired, write, options = {}) {
  const unused = [...previous];
  const fileIds = desired.map(({ hash }) => {
    const i = unused.findIndex((p) => p.hash !== void 0 && p.hash === hash);
    return i < 0 ? void 0 : unused.splice(i, 1)[0].id;
  });
  const todo = desired.flatMap((d, i) => fileIds[i] === void 0 ? [i] : []);
  const uploaded = [];
  const failures = await pool(todo, options.concurrency ?? 1, async (i) => {
    const id = await desired[i].upload();
    fileIds[i] = id;
    uploaded.push(id);
  });
  const cleanUp = async () => {
    let all = true;
    for (const id of uploaded) {
      try {
        await client.deleteFile(id);
      } catch {
        all = false;
      }
    }
    return all;
  };
  if (failures.length > 0) {
    await cleanUp();
    throw failures[0];
  }
  const ids = fileIds;
  let result;
  try {
    result = await write(ids);
  } catch (e) {
    if (uploaded.length === 0) throw e;
    const deleted = definitelyNotAttached(e) && await cleanUp();
    throw new FileSwapError(uploaded, deleted, { cause: e });
  }
  const swap = { fileIds: ids, uploaded, deleted: [], undeleted: [], result };
  const kept = new Set(ids);
  for (const { id } of unused) {
    if (kept.has(id)) continue;
    try {
      await client.deleteFile(id);
      swap.deleted.push(id);
    } catch (error) {
      swap.undeleted.push({ id, error });
    }
  }
  return swap;
}
function attachedFiles(m) {
  const ids = (m?.files ?? []).map((f) => f["id"]).filter((id) => typeof id === "string");
  const hashes = m?.metadata?.event_payload?.[FILE_HASHES];
  const aligned = Array.isArray(hashes) && hashes.length === ids.length && hashes.every((h) => typeof h === "string");
  return ids.map((id, i) => aligned ? { id, hash: hashes[i] } : { id });
}
function withFiles(m, fileIds, hashes) {
  const msg = toMsg(m);
  return {
    ...msg,
    files: fileIds,
    metadata: {
      event_type: msg.metadata?.event_type ?? "thrds",
      event_payload: { ...msg.metadata?.event_payload, [FILE_HASHES]: hashes }
    }
  };
}
var CHANNEL_ID = /^[CDG][A-Z0-9]{6,}$/;
var sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function toUser(raw) {
  const profile = raw["profile"] ?? {};
  const images = {};
  for (const [k, v] of Object.entries(profile)) {
    const m = /^image_(\w+)$/.exec(k);
    if (m && typeof v === "string") images[m[1]] = v;
  }
  const str = (v) => typeof v === "string" && v ? v : void 0;
  const user = {
    id: raw["id"],
    name: raw["name"] ?? "",
    images,
    isBot: raw["is_bot"] === true,
    deleted: raw["deleted"] === true
  };
  const realName = str(profile["real_name"]) ?? str(raw["real_name"]);
  if (realName) user.realName = realName;
  const displayName = str(profile["display_name"]);
  if (displayName) user.displayName = displayName;
  const email = str(profile["email"]);
  if (email) user.email = email;
  if (images["192"]) user.image = images["192"];
  const tz = str(raw["tz"]);
  if (tz) user.tz = tz;
  return user;
}
function unfurlFields(u) {
  if (u === "omit") return {};
  if (typeof u === "boolean") return { unfurl_links: u, unfurl_media: u };
  const out = {};
  if (u.links !== void 0) out["unfurl_links"] = u.links;
  if (u.media !== void 0) out["unfurl_media"] = u.media;
  return out;
}
var SlackClient = class _SlackClient {
  token;
  username;
  iconUrl;
  iconEmoji;
  options;
  _channel;
  shared;
  unfurl;
  skipOp = false;
  constructor(options, shared) {
    this.options = options;
    this.token = options.token;
    this._channel = options.channel;
    this.username = options.username;
    this.iconUrl = options.iconUrl;
    this.iconEmoji = options.iconEmoji;
    this.unfurl = options.unfurl ?? !(options.suppressUnfurls ?? true);
    this.shared = shared ?? { users: /* @__PURE__ */ new Map(), loading: /* @__PURE__ */ new Map() };
  }
  /** The channel thread operations act in; throws if the client wasn't given one. */
  get channel() {
    if (this._channel === void 0) throw new Error("SlackClient: no channel (pass `channel`, or use `in(channel)`)");
    return this._channel;
  }
  /** The same client (token, options, caches) acting in another channel. */
  in(channel) {
    return new _SlackClient({ ...this.options, channel }, this.shared);
  }
  /** The same client and caches with some options changed (e.g. `{ unfurl: true }`, or a different `channel`). */
  with(options) {
    return new _SlackClient({ ...this.options, ...options }, this.shared);
  }
  now() {
    return (this.options.now ?? Date.now)();
  }
  /** Call any Web API method with this client's token and transport options; `options` override them per call. */
  async api(method, body = {}, options = {}) {
    return (await this.call(method, body, options)).json;
  }
  async call(method, body, options) {
    const merged = { ...this.options, ...options };
    const gap = merged.minIntervalMs;
    if (gap && encodingOf(method, merged) !== "get") {
      const wait = (this.shared.lastWrite ?? -Infinity) + gap - this.now();
      if (wait > 0) await (merged.sleep ?? sleep)(wait);
      this.shared.lastWrite = this.now();
    }
    return (merged.transport ?? slackCall)(this.token, method, body, merged);
  }
  /** Every item of a cursor-paginated method; `key` is the response field holding the items. */
  paginate(method, params, key, options = {}) {
    return paginate(
      (cursor) => this.api(method, { ...params, ...cursor ? { cursor } : {} }, options),
      key
    );
  }
  /** The token's identity and scopes, from one cached `auth.test`. */
  async auth() {
    this.shared.auth ??= this.call("auth.test", {}, {}).then(({ json, headers }) => {
      const auth = {
        userId: json["user_id"],
        scopes: new Set(
          (headers.get("x-oauth-scopes") ?? "").split(",").map((s) => s.trim()).filter(Boolean)
        )
      };
      if (typeof json["bot_id"] === "string") auth.botId = json["bot_id"];
      if (typeof json["team_id"] === "string") auth.teamId = json["team_id"];
      return auth;
    });
    try {
      return await this.shared.auth;
    } catch (e) {
      delete this.shared.auth;
      throw e;
    }
  }
  /**
   * The authenticated bot's `user_id` and `bot_id`.
   *
   * Slack returns `user: null` on `bot_message` events — the bot's identity
   * lives in `bot_id`. Matching only `user_id` mis-labels our own posts as
   * non-editable, which makes `sync()` re-post the whole thread every run.
   */
  async botIds() {
    const { userId, botId } = await this.auth();
    return botId === void 0 ? { userId } : { userId, botId };
  }
  /** The token's OAuth scopes. */
  async scopes() {
    return (await this.auth()).scopes;
  }
  /** Whether per-message `username` / `icon_url` will be honored (`chat:write.customize`). */
  async canCustomizeSender() {
    return (await this.scopes()).has("chat:write.customize");
  }
  toMessage(raw, ids) {
    const msg = {
      id: raw.ts,
      content: raw.text ?? "",
      editable: raw.user === ids.userId || ids.botId !== void 0 && raw.bot_id === ids.botId
    };
    const stamped = raw.metadata?.event_payload?.[THRDS_HASH];
    if (typeof stamped === "string") msg.key = `thrds:${stamped}`;
    if (raw.user) msg.user = raw.user;
    if (raw.bot_id) msg.botId = raw.bot_id;
    const username = raw.username ?? raw.bot_profile?.name;
    if (username) msg.username = username;
    if (raw.subtype) msg.subtype = raw.subtype;
    if (raw.thread_ts) msg.threadTs = raw.thread_ts;
    if (raw.reply_count !== void 0) msg.replyCount = raw.reply_count;
    if (raw.latest_reply) msg.latestReply = raw.latest_reply;
    if (raw.blocks) msg.blocks = raw.blocks;
    if (raw.attachments) msg.attachments = raw.attachments;
    if (raw.files) msg.files = raw.files;
    if (raw.metadata) msg.metadata = raw.metadata;
    if (raw.reactions) msg.reactions = raw.reactions;
    return msg;
  }
  /** A thread's messages (parent first), every page, with metadata. */
  async list(threadId) {
    const ids = await this.botIds();
    const raw = await collect(
      this.paginate(
        "conversations.replies",
        { channel: this.channel, ts: threadId, include_all_metadata: true, limit: 200 },
        "messages"
      )
    );
    let messages = raw.map((m) => this.toMessage(m, ids));
    if (this.skipOp && messages.length > 0) {
      messages = messages.slice(1);
    }
    return messages;
  }
  /** The channel's top-level messages, newest first, lazily across pages. */
  async *history(options = {}) {
    const ids = await this.botIds();
    const { limit = 200, ...range } = options;
    for await (const raw of this.paginate(
      "conversations.history",
      { channel: this.channel, include_all_metadata: true, limit, ...range },
      "messages"
    )) {
      yield this.toMessage(raw, ids);
    }
  }
  /**
   * Every message in the channel back to `oldest`: each top-level message (newest first), followed by its thread's
   * replies when `includeReplies` (for auditing bots that post into threads).
   */
  async *messages(options = {}) {
    const { includeReplies = false, ...range } = options;
    for await (const m of this.history(range)) {
      yield m;
      if (includeReplies && (m.replyCount ?? 0) > 0) {
        for (const reply of (await this.list(m.id)).slice(1)) yield reply;
      }
    }
  }
  /**
   * The first message tagged with `metadata.event_type === eventType` whose payload satisfies `match`: in a thread
   * (`threadTs`), else the channel's history back to `oldest`. How a bot finds "its" message without a database.
   */
  async findByMetadata(eventType, match = () => true, options = {}) {
    return this.find(
      (m) => m.metadata?.event_type === eventType && match(m.metadata.event_payload ?? {}),
      options
    );
  }
  /**
   * The first message satisfying `hit`: in a thread (`threadTs`), else the channel's history back to `oldest` (with
   * thread replies, when `includeReplies`).
   */
  async find(hit, options = {}) {
    if (options.threadTs !== void 0) {
      return (await this.list(options.threadTs)).find(hit) ?? null;
    }
    const range = {};
    if (options.oldest !== void 0) range.oldest = options.oldest;
    if (options.includeReplies !== void 0) range.includeReplies = options.includeReplies;
    for await (const m of this.messages(range)) {
      if (hit(m)) return m;
    }
    return null;
  }
  /** The request body a message sends: text, blocks, attachments, metadata (hash-stamped when rich), flags. */
  body(m) {
    const msg = toMsg(m);
    const data = {
      channel: this.channel,
      text: msg.text,
      ...unfurlFields(msg.unfurl ?? this.unfurl)
    };
    if (this.options.parse !== void 0) data["parse"] = this.options.parse;
    if (this.options.linkNames !== void 0) data["link_names"] = this.options.linkNames;
    if (msg.blocks !== void 0) data["blocks"] = msg.blocks;
    if (msg.attachments !== void 0) data["attachments"] = msg.attachments;
    if (isRich(msg) && (msg.stamp ?? this.options.stamp ?? true)) {
      data["metadata"] = {
        event_type: msg.metadata?.event_type ?? "thrds",
        event_payload: { ...msg.metadata?.event_payload, [THRDS_HASH]: msgHash(msg) }
      };
    } else if (msg.metadata !== void 0) {
      data["metadata"] = msg.metadata;
    }
    return data;
  }
  sent(id, m) {
    const msg = toMsg(m);
    const key = msg.stamp ?? this.options.stamp ?? true ? contentKey(msg) : msg.text;
    return key === msg.text ? { id, content: msg.text } : { id, content: msg.text, key };
  }
  /**
   * Post a message (a thread reply with `threadId`). Its sender overrides the client's default sender. `files` are
   * attached by an edit right after the post; if that edit fails, this throws `FilesNotAttachedError`. Files with a
   * sender override (`username`, `iconEmoji`, `iconUrl`) throw `CustomSenderFilesError` before posting (Slack
   * wouldn't show them).
   */
  async post(m, threadId) {
    const msg = toMsg(m);
    const { files, ...bare } = msg;
    const attach = files !== void 0 && files.length > 0;
    if (attach) assertFilesAttachable(senderOverrides(msg, this));
    const data = this.body(attach ? bare : msg);
    const username = msg.username ?? this.username;
    const iconUrl = msg.iconUrl ?? this.iconUrl;
    const iconEmoji = msg.iconEmoji ?? this.iconEmoji;
    if (username !== void 0) data["username"] = [...username].slice(0, USERNAME_MAX).join("");
    if (iconUrl !== void 0) data["icon_url"] = iconUrl;
    else if (iconEmoji !== void 0) data["icon_emoji"] = iconEmoji;
    if (threadId !== void 0) {
      data["thread_ts"] = threadId;
      if (msg.replyBroadcast) data["reply_broadcast"] = true;
    }
    const result = await this.api("chat.postMessage", data);
    const ts = result["ts"];
    if (typeof ts !== "string" || !ts) throw new SlackApiError("chat.postMessage", "invalid_response", 200, result, void 0, "http");
    if (attach) {
      try {
        return await this.edit(ts, msg);
      } catch (e) {
        throw new FilesNotAttachedError(ts, { cause: e });
      }
    }
    return this.sent(ts, msg);
  }
  /**
   * Edit a message's text, blocks, attachments, attached files and metadata. Slack ignores sender fields on an edit.
   * To clear blocks, attachments or files, pass `[]`; omitting them leaves them as they were. Detaching a file doesn't
   * delete it (`deleteFile`). For Slack's raw reply (`message`), call `api("chat.update", …)` directly.
   *
   * Attaching files from a client (or `msg`) with a sender override throws `CustomSenderFilesError` before writing:
   * that client's posts carry the override, and Slack shows no files on those. Edit with a client without one
   * (`with`). Otherwise the update's response is checked: if its `message` is a `bot_message`, or lists files without
   * all of the new ones, the edit landed but the files didn't, and this throws `CustomSenderFilesError` (with `ts`).
   */
  async edit(messageId, m) {
    const msg = toMsg(m);
    const attach = msg.files !== void 0 && msg.files.length > 0;
    if (attach) assertFilesAttachable(senderOverrides(msg, this));
    const data = { ...this.body(msg), ts: messageId };
    if (msg.files !== void 0) data["file_ids"] = msg.files;
    const result = await this.api("chat.update", data);
    if (attach) {
      const echoed = result["message"];
      const shown = echoed?.files === void 0 ? void 0 : new Set(echoed.files.map((f) => f.id));
      if (echoed?.subtype === "bot_message" || shown !== void 0 && !msg.files.every((id) => shown.has(id))) {
        throw new CustomSenderFilesError(echoed?.username === void 0 ? void 0 : `username "${echoed.username}"`, messageId);
      }
    }
    return this.sent(messageId, msg);
  }
  /**
   * Upload a file (`files.getUploadURLExternal`, the bytes, `files.completeUploadExternal`); returns its id. Unshared
   * unless `channel` is given: attach it to a message with `Msg.files`, or reference it from an `image` block. `data`
   * is held in memory, unless it's an `UploadStream`. `uploadFiles` uploads several at once.
   */
  async upload(name, data, options = {}) {
    const { title, altText, ...shared } = options;
    const [id] = await this.uploadFiles([{ name, data, title, altText }], shared);
    return id;
  }
  /**
   * Upload several files and complete them together (one `files.completeUploadExternal`); returns their ids, in order.
   * With `channel`, Slack shares them as one file message, with `initialComment` as its text (in `threadTs`'s thread,
   * if given): an album of photos is one message, not one per photo. Each file's bytes go out as `upload` sends them
   * (`concurrency` at a time). If one fails, the call throws before completing any: Slack discards uploads that are
   * never completed. `processed` waits for all of them; one that isn't processed in time fails the call, and unshared
   * uploads are all deleted.
   */
  async uploadFiles(files, options = {}) {
    if (files.length === 0) throw new RangeError("uploadFiles: no files");
    const ids = [];
    const failures = await pool(files, options.concurrency ?? 1, async ({ name, data, altText }, i) => {
      const body = isUploadStream(data) ? data : await toBytes(data);
      const length = body instanceof Uint8Array ? body.byteLength : body.length;
      if (!Number.isSafeInteger(length) || length < 0) throw new RangeError(`upload: length ${length} isn't a byte count`);
      const request = { filename: name, length };
      if (altText !== void 0) request["alt_txt"] = altText;
      const target = await this.api("files.getUploadURLExternal", request);
      await this.sendUpload(target["upload_url"], body);
      ids[i] = target["file_id"];
    });
    if (failures.length > 0) throw failures[0];
    const done = { files: files.map(({ name, title }, i) => ({ id: ids[i], title: title ?? name })) };
    if (options.channel !== void 0) {
      done["channel_id"] = options.channel;
      if (options.initialComment !== void 0) done["initial_comment"] = options.initialComment;
      if (options.threadTs !== void 0) done["thread_ts"] = options.threadTs;
    }
    await this.api("files.completeUploadExternal", done);
    const processed = options.processed ?? options.channel === void 0;
    if (processed) {
      const { timeoutMs: limit = 3e4, intervalMs = 500 } = processed === true ? {} : processed;
      const start = this.now();
      const discard = async () => {
        if (options.channel !== void 0) return false;
        let all = true;
        for (const id of ids) {
          try {
            await this.deleteFile(id);
          } catch {
            all = false;
          }
        }
        return all;
      };
      const them = ids.length === 1 ? "the upload" : "the uploads";
      let pending = [...ids];
      const maxPolls = Math.floor(limit / intervalMs) + 1;
      for (let poll = 1; ; poll++) {
        const still = [];
        for (const id of pending) {
          let info;
          try {
            info = await this.fileInfo(id);
          } catch (e) {
            if (!(e instanceof SlackApiError && e.code === "missing_scope")) throw e;
            const deleted = await discard();
            throw new Error(
              `upload: waiting for Slack to process ${id} (files.info) needs files:read on this token; add the scope, or pass { processed: false }${deleted ? ` (deleted ${them})` : ""}`,
              { cause: e }
            );
          }
          if (!isProcessed(info)) still.push(id);
        }
        pending = still;
        if (pending.length === 0) break;
        if (poll >= maxPolls || this.now() - start + intervalMs > limit) {
          throw new FileNotProcessedError(pending[0], this.now() - start, await discard(), ids.length);
        }
        await (this.options.sleep ?? sleep)(intervalMs);
      }
    }
    return ids;
  }
  /**
   * POST an upload's bytes to its `upload_url`, retrying (like `slackCall`, up to `retries`, exponential from 1 s, or
   * `Retry-After`) on a 429, a 5xx, a timeout or a dropped connection. That's safe: until `completeUploadExternal`,
   * a re-sent body just replaces the last one. A stream is re-sent only if it comes from a function.
   */
  async sendUpload(url, upload) {
    const { fetch: fetchImpl = globalThis.fetch, timeoutMs = 3e4, retries = 3, maxRetryWaitMs, onRetry } = this.options;
    const wait = this.options.sleep ?? sleep;
    for (let attempt = 0; ; attempt++) {
      let failure;
      let waitMs = 1e3 * 2 ** attempt;
      let reason;
      let mismatch;
      let body;
      if (upload instanceof Uint8Array) body = { body: upload };
      else {
        const stream = typeof upload.stream === "function" ? await upload.stream() : upload.stream;
        body = fixedLengthBody(stream.pipeThrough(exactLength(upload.length, (e) => mismatch = e)), upload.length);
      }
      try {
        const response = await fetchImpl(url, {
          method: "POST",
          ...body,
          ...timeoutMs > 0 ? { signal: AbortSignal.timeout(timeoutMs) } : {}
        });
        await response.text();
        if (response.ok) return;
        failure = new SlackApiError("upload_url", `http_${response.status}`, response.status);
        if (response.status === 429) {
          const after = Number(response.headers.get("Retry-After"));
          if (Number.isFinite(after) && after >= 0) waitMs = after * 1e3;
          reason = "http_429";
        } else if (response.status >= 500) reason = "server_error";
        else throw failure;
      } catch (e) {
        if (e instanceof SlackApiError) throw e;
        if (mismatch !== void 0) throw mismatch;
        const timedOut = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
        failure = timedOut ? new SlackApiError("upload_url", "timeout", 0) : new SlackApiError("upload_url", "transport_error", 0, void 0, void 0, "transport", { cause: e });
        reason = timedOut ? "timeout" : "transport";
      }
      const resendable = upload instanceof Uint8Array || typeof upload.stream === "function";
      if (!resendable || attempt >= retries || maxRetryWaitMs !== void 0 && waitMs > maxRetryWaitMs) throw failure;
      onRetry?.({ method: "upload_url", attempt: attempt + 1, waitMs, reason });
      await wait(waitMs);
    }
  }
  /**
   * Keep the files attached to message `ts` current: each of `files` is uploaded unless the message already has a file
   * with the same bytes, then the message is edited to `m` with exactly those files, in order, and the files it no
   * longer has are deleted. The previous files (and their content hashes, from the message's metadata) are read from
   * the message (a history scope), unless `previous` is given. See `swapFiles` for failures; `upsertFiles` is the
   * stored-state version.
   *
   * A message with a sender override (`bot_message`, when it was read) or a client with one throws
   * `CustomSenderFilesError` before uploading anything. One only the update's response reveals throws it after,
   * having deleted this run's uploads.
   */
  async replaceFiles(ts, files, m, options = {}) {
    const target = options.previous === void 0 ? await this.message(ts) : void 0;
    if (files.length > 0) assertFilesAttachable(senderOverrides(toMsg(m), this), target);
    const previous = options.previous ?? attachedFiles(target ?? null);
    const desired = await Promise.all(
      files.map(async ({ name, data, ...uploadOptions }) => {
        const bytes = await toBytes(data);
        return { hash: hash53Bytes(bytes), upload: () => this.upload(name, bytes, uploadOptions) };
      })
    );
    const hashes = desired.map((d) => d.hash);
    const { result: _result, ...swap } = await swapFiles(
      this,
      previous,
      desired,
      (ids) => this.edit(ts, withFiles(m, ids, hashes)),
      options.concurrency !== void 0 ? { concurrency: options.concurrency } : {}
    );
    return swap;
  }
  /** `replaceFiles` with one file. */
  async replaceFile(ts, file, m, options = {}) {
    const swap = await this.replaceFiles(ts, [file], m, options);
    return { ...swap, fileId: swap.fileIds[0] };
  }
  /** A file's `files.info` record (`mimetype`, `name`, `shares`, `url_private`, …). */
  async fileInfo(id) {
    return (await this.api("files.info", { file: id }))["file"];
  }
  /** Delete a file (`files.delete`), e.g. the one an edit just replaced. A file that's already gone is fine. */
  async deleteFile(id) {
    try {
      await this.api("files.delete", { file: id });
    } catch (e) {
      if (!(e instanceof SlackApiError && (e.code === "file_not_found" || e.code === "file_deleted"))) throw e;
    }
  }
  /**
   * One message by ts, read cheaply (`conversations.replies`, `limit: 1`): a thread parent or top-level message, with
   * its reactions and reply count. Null if it's gone.
   */
  async message(ts) {
    let result;
    try {
      result = await this.api("conversations.replies", { channel: this.channel, ts, limit: 1, include_all_metadata: true });
    } catch (e) {
      if (e instanceof SlackApiError && (e.code === "thread_not_found" || e.code === "message_not_found")) return null;
      throw e;
    }
    const raw = (result["messages"] ?? [])[0];
    if (!raw || raw.ts !== ts) return null;
    return this.toMessage(raw, await this.botIds());
  }
  /** How many replies a thread has (0 for a message without one). Needs a history scope on this token. */
  async replyCount(ts) {
    const result = await this.api("conversations.replies", { channel: this.channel, ts });
    const messages = result["messages"] ?? [];
    return messages[0]?.reply_count ?? Math.max(0, messages.length - 1);
  }
  /**
   * Delete a message. Unless `orphansOk`, first refuses (`OrphanedRepliesError`) if it has thread replies, which
   * needs a history scope on this token: with a token that only has `chat:write`, check `replyCount` with another
   * client first and pass `orphansOk`.
   */
  async delete(messageId, options = {}) {
    if (!options.orphansOk) {
      let replies;
      try {
        replies = await this.replyCount(messageId);
      } catch (e) {
        if (e instanceof SlackApiError && e.code === "missing_scope") {
          throw new Error(
            "delete: the orphaned-replies check (conversations.replies) needs a history scope on this token; check replyCount() with a client that has one, then pass { orphansOk: true }",
            { cause: e }
          );
        }
        throw e;
      }
      if (replies > 0) {
        throw new OrphanedRepliesError(messageId, replies);
      }
    }
    await this.api("chat.delete", {
      channel: this.channel,
      ts: messageId
    });
  }
  /** A message only `user` sees; returns its `message_ts`. Ephemerals can't be read back, so nothing is stamped. */
  async postEphemeral(user, m, options = {}) {
    const { metadata: _metadata, ...msg } = toMsg(m);
    const data = { ...this.body({ ...msg, stamp: false }), user };
    if (options.threadTs !== void 0) data["thread_ts"] = options.threadTs;
    const result = await this.api("chat.postEphemeral", data);
    return result["message_ts"];
  }
  async permalink(messageTs) {
    const result = await this.api(
      "chat.getPermalink",
      { channel: this.channel, message_ts: messageTs }
    );
    return result["permalink"];
  }
  /** Add a reaction (no-op if we already reacted). */
  async react(ts, name) {
    try {
      await this.api("reactions.add", { channel: this.channel, timestamp: ts, name: name.replace(/^:|:$/g, "") });
    } catch (e) {
      if (!(e instanceof SlackApiError && e.code === "already_reacted")) throw e;
    }
  }
  /** Remove our reaction (no-op if it isn't there). */
  async unreact(ts, name) {
    try {
      await this.api("reactions.remove", { channel: this.channel, timestamp: ts, name: name.replace(/^:|:$/g, "") });
    } catch (e) {
      if (!(e instanceof SlackApiError && e.code === "no_reaction")) throw e;
    }
  }
  async reactions(ts) {
    const result = await this.api("reactions.get", { channel: this.channel, timestamp: ts, full: true });
    return result["message"]?.reactions ?? [];
  }
  async cachedUser(key, load, fresh = false) {
    const { users, loading } = this.shared;
    const hit = users.get(key);
    if (!fresh && hit && hit.expires > this.now()) return hit.value;
    const inflight = loading.get(key);
    if (inflight) return inflight;
    const remember = (value, ttl) => {
      users.delete(key);
      users.set(key, { value, expires: this.now() + ttl });
      const cap = this.options.userCacheSize ?? MAX_CACHED_USERS;
      while (users.size > cap) users.delete(users.keys().next().value);
    };
    const p = (async () => {
      try {
        const user = await load();
        remember(user, USER_TTL_MS);
        return user;
      } catch (e) {
        if (e instanceof SlackApiError && (e.code === "users_not_found" || e.code === "user_not_found")) {
          remember(null, NOT_FOUND_TTL_MS);
          return null;
        }
        throw e;
      } finally {
        loading.delete(key);
      }
    })();
    loading.set(key, p);
    return p;
  }
  /** A user by id (`users.info`), cached; null if there's no such user. `fresh` skips the cache (authz checks). */
  async userInfo(id, options = {}) {
    return this.cachedUser(
      `id:${id}`,
      async () => toUser((await this.api("users.info", { user: id }))["user"]),
      options.fresh
    );
  }
  /** A user by email (`users.lookupByEmail`, needs `users:read.email`), cached; null if none. */
  async userByEmail(email, options = {}) {
    const normalized = email.trim().toLowerCase();
    return this.cachedUser(
      `email:${normalized}`,
      async () => toUser((await this.api("users.lookupByEmail", { email: normalized }))["user"]),
      options.fresh
    );
  }
  /** A user group's member ids, by id (`S…`) or handle (`@eng-leads` / `eng-leads`). */
  async usergroupMembers(idOrHandle) {
    let id = idOrHandle.replace(/^@/, "");
    if (!/^S[A-Z0-9]+$/.test(id)) {
      const groups = (await this.api("usergroups.list", {}))["usergroups"] ?? [];
      const group = groups.find((g) => g.handle === id);
      if (!group) throw new SlackApiError("usergroups.list", "no_such_subteam", 200);
      id = group.id;
    }
    return (await this.api("usergroups.users.list", { usergroup: id }))["users"] ?? [];
  }
  /** Every workspace member (`users.list`), lazily. */
  users() {
    const client = this;
    return (async function* () {
      for await (const raw of client.paginate("users.list", { limit: 200 }, "members")) {
        yield toUser(raw);
      }
    })();
  }
  /**
   * A sender that looks like a user (by id or email): their display/real name and Slack photo. Pair with `/avatar`'s `badgedSvg` to
   * mark the post as automated. Null for an unknown user (or a deactivated one, unless `includeDeleted`).
   */
  async senderFor(userIdOrEmail, options = {}) {
    const user = userIdOrEmail.includes("@") ? await this.userByEmail(userIdOrEmail) : await this.userInfo(userIdOrEmail);
    if (!user || user.deleted && !options.includeDeleted) return null;
    const name = user.displayName ?? user.realName ?? user.name;
    const sender = { username: [...`${name}${options.suffix ?? ""}`].slice(0, USERNAME_MAX).join("") };
    const icon = options.iconUrl ?? (options.imageSize ? user.images[options.imageSize] : void 0) ?? user.image;
    if (icon) sender.iconUrl = icon;
    return sender;
  }
  /**
   * A channel's id from `#name`, `name` or an id (returned as-is), via `conversations.list`, cached for
   * `CHANNEL_TTL_MS`. `refresh` re-lists now; `includeArchived` also matches archived channels.
   */
  async channelId(nameOrId, options = {}) {
    const name = nameOrId.replace(/^#/, "");
    if (CHANNEL_ID.test(name)) return name;
    const archived = options.includeArchived ?? false;
    const cached = this.shared.channels;
    if (options.refresh || !cached || cached.expires <= this.now() || cached.archived !== archived) {
      const value = (async () => {
        const map = /* @__PURE__ */ new Map();
        for await (const c of this.paginate(
          "conversations.list",
          { types: "public_channel,private_channel", exclude_archived: !archived, limit: 1e3 },
          "channels"
        )) {
          map.set(c.name, c.id);
        }
        return map;
      })();
      this.shared.channels = { value, expires: this.now() + CHANNEL_TTL_MS, archived };
    }
    let channels;
    try {
      channels = await this.shared.channels.value;
    } catch (e) {
      delete this.shared.channels;
      throw e;
    }
    const id = channels.get(name);
    if (id === void 0) throw new SlackApiError("conversations.list", "channel_not_found", 200);
    return id;
  }
  /** Forget cached channel names (after archiving / re-creating one). */
  invalidateChannels() {
    delete this.shared.channels;
  }
  /** The DM (one user) or group DM (several) channel id, opening it if needed. */
  async openDm(users) {
    const result = await this.api("conversations.open", { users: [].concat(users).join(",") });
    return result["channel"].id;
  }
  /** Open a modal (`views.open`); returns the view, whose `id`/`hash` `updateView` takes. */
  async openView(triggerId, view, options = {}) {
    return (await this.api("views.open", { trigger_id: triggerId, view }, options))["view"];
  }
  async pushView(triggerId, view, options = {}) {
    return (await this.api("views.push", { trigger_id: triggerId, view }, options))["view"];
  }
  /** Update a modal by `viewId` or `externalId`; pass the last-seen `hash` to refuse a stale overwrite. */
  async updateView(view, target, options = {}) {
    const data = { view };
    if (target.viewId !== void 0) data["view_id"] = target.viewId;
    if (target.externalId !== void 0) data["external_id"] = target.externalId;
    if (target.hash !== void 0) data["hash"] = target.hash;
    return (await this.api("views.update", data, options))["view"];
  }
  /** Publish a user's App Home tab. */
  async publishHome(userId, view) {
    await this.api("views.publish", { user_id: userId, view });
  }
  async sync(thread, options = {}) {
    const { threadTs, suppressUnfurls, ...rest } = options;
    const prior = this.unfurl;
    if (suppressUnfurls !== void 0) this.unfurl = !suppressUnfurls;
    try {
      return await sync(this, thread, threadTs, rest);
    } finally {
      this.unfurl = prior;
    }
  }
  /**
   * Sync a linked summary thread.
   *
   * In Slack the thread parent (OP) is the first message in
   * `conversations.replies`. This method manages the OP separately
   * (setting it to `summaryPrefix`) and syncs bullets + details as thread
   * replies. Two phases: post all messages with placeholder URLs first
   * (to obtain real message ids), then edit summaries with real
   * permalinks.
   */
  async syncLinked(linked, options = {}) {
    const {
      threadTs: providedThreadTs,
      dryRun = false,
      pace = 0.4,
      jitter = 0,
      suppressUnfurls = true
    } = options;
    const linkedReplies = {
      summaryPrefix: "",
      sections: linked.sections,
      summarySuffix: linked.summarySuffix
    };
    const [detailMsgs, sectionStarts] = buildDetailMessages(
      linked.sections,
      SLACK_MESSAGE_LIMIT
    );
    const placeholderUrls = linked.sections.map(() => DETAIL_URL_PLACEHOLDER);
    const summaryMsgs = buildSummaryMessages(
      linkedReplies,
      placeholderUrls,
      SLACK_MESSAGE_LIMIT,
      slackBullet
    );
    const nSummary = summaryMsgs.length;
    const allReplyMsgs = [...summaryMsgs, ...detailMsgs];
    let threadTs = providedThreadTs;
    if (threadTs === void 0) {
      if (!dryRun) {
        const opContent = linked.summaryPrefix || " ";
        const op = await this.post(opContent);
        threadTs = op.id;
      } else {
        threadTs = "<new>";
      }
    } else if (linked.summaryPrefix && !dryRun) {
      await this.edit(threadTs, linked.summaryPrefix);
    }
    this.skipOp = true;
    let result;
    try {
      result = await this.sync(
        { messages: allReplyMsgs },
        { threadTs, dryRun, pace, jitter, suppressUnfurls }
      );
    } finally {
      this.skipOp = false;
    }
    if (dryRun) {
      return {
        threadId: threadTs,
        summaryIds: result.messageIds.slice(0, nSummary),
        detailIds: result.messageIds.slice(nSummary),
        sectionDetailIds: {}
      };
    }
    const detailIds = result.messageIds.slice(nSummary);
    const summaryIds = result.messageIds.slice(0, nSummary);
    const sectionDetailIds = {};
    const realLinks = [];
    for (let i = 0; i < linked.sections.length; i++) {
      if (i > 0 && pace > 0) {
        await sleep((pace + Math.random() * jitter) * 1e3);
      }
      const detailIdx = sectionStarts[i];
      const detailMsgId = detailIds[detailIdx];
      sectionDetailIds[linked.sections[i].title] = detailMsgId;
      realLinks.push(await this.permalink(detailMsgId));
    }
    const finalSummaries = buildSummaryMessages(
      linkedReplies,
      realLinks,
      SLACK_MESSAGE_LIMIT,
      slackBullet
    );
    for (let i = 0; i < summaryIds.length; i++) {
      if (i > 0 && pace > 0) {
        await sleep((pace + Math.random() * jitter) * 1e3);
      }
      await this.edit(summaryIds[i], finalSummaries[i]);
    }
    return {
      threadId: result.threadId,
      summaryIds,
      detailIds,
      sectionDetailIds
    };
  }
};

export {
  SLACK_API,
  SlackApiError,
  NON_IDEMPOTENT,
  encodingOf,
  slackCall,
  slackApi,
  paginate,
  collect,
  defaultBullet,
  splitBody,
  buildDetailMessages,
  buildSummaryMessages,
  SLACK_MESSAGE_LIMIT,
  SLACK_SECTION_LIMIT,
  SLACK_BLOCKS_LIMIT,
  codePoints,
  utf8Bytes,
  sectionBlocks,
  storedBytes,
  fallbackText,
  USERNAME_MAX,
  USER_TTL_MS,
  NOT_FOUND_TTL_MS,
  MAX_CACHED_USERS,
  CHANNEL_TTL_MS,
  webClientTransport,
  FilesNotAttachedError,
  CustomSenderFilesError,
  assertFilesAttachable,
  senderOverrides,
  FileNotProcessedError,
  FileSwapError,
  FILE_HASHES,
  isProcessed,
  isUploadStream,
  UploadLengthError,
  toBytes,
  definitelyNotAttached,
  swapFiles,
  attachedFiles,
  withFiles,
  SlackClient
};
//# sourceMappingURL=chunk-BMZEYXQZ.js.map