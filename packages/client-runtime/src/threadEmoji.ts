const SUBJECTS: ReadonlyArray<readonly [string, string]> = [
  ["🧵", "subagent delegate delegation"],
  ["🗂️", "sidebar panel dock shelf folder layout tab tabs pane"],
  ["🎨", "ui ux design style css theme color colour icon logo font brand rebrand mark"],
  ["🌙", "dark night"],
  ["📱", "mobile phone iphone ios ipad tablet nitro expo simulator"],
  ["🤖", "android adb"],
  ["🖥️", "desktop electron window windows monitor"],
  ["🍎", "mac macos apple xcode"],
  ["🐧", "linux debian ubuntu proxmox"],
  ["🧪", "test spec e2e flaky vitest playwright scenario"],
  ["🐛", "bug crash error broken regression flicker freeze hang"],
  ["⚡", "perf performance speed slow fast latency cpu gpu lag optimization optimize"],
  ["🧠", "memory leak ram"],
  ["📝", "doc readme documentation copy text wording changelog note notes"],
  ["🚀", "release ship launch version tag"],
  ["🔌", "server backend api rpc websocket socket endpoint port"],
  ["🗄️", "database db sql sqlite migration schema postgres"],
  ["🔑", "auth login signin logout password token oauth credential pairing sso session key"],
  ["🛡️", "security secure permission sandbox vulnerability defender firewall"],
  ["🌿", "git branch commit worktree upstream fork"],
  ["🔀", "pr"],
  ["💻", "terminal shell cli bash zsh fish console"],
  ["🌐", "browser web chrome chromium webkit safari page url link site website"],
  ["🖼️", "image picture screenshot photo png svg avatar"],
  ["🎬", "video record recording clip movie player playback episode subtitle chapter"],
  ["🎧", "audio sound voice speech music mic airplay"],
  ["😀", "emoji"],
  ["🔔", "notification notify alert toast badge push"],
  ["🔍", "search find filter query ocr"],
  ["⚙️", "setting config configuration preference option toggle"],
  ["⌨️", "keyboard shortcut keybinding hotkey"],
  ["🖱️", "mouse click drag drop scroll gesture swipe touch wheel"],
  ["💬", "chat message composer prompt reply conversation comment discussion"],
  ["✨", "agent model ai llm claude codex gpt gemini provider opus sonnet haiku"],
  ["⏰", "schedule cron timer clock snooze wake reminder"],
  ["📅", "calendar date"],
  ["🌍", "translate translation i18n language locale japanese rtl"],
  ["💾", "storage disk file upload download attachment zip backup space"],
  ["📡", "network connect connection remote tunnel relay tailscale wifi ssh mesh"],
  ["🔄", "sync cache refresh reload restart"],
  ["📊", "chart graph metric analytics dashboard stats telemetry"],
  ["💰", "money price pricing billing payment cost subscription"],
  ["🎮", "game gaming steam"],
  ["🐳", "docker container compose kubernetes"],
  ["🦀", "rust cargo"],
  ["🐍", "python pip"],
  ["🏗️", "build compile bundle vite ci pipeline workflow"],
  ["🧹", "refactor cleanup tidy simplify rename lint format dedupe duplicate"],
  ["🎞️", "animation motion transition"],
  ["🗺️", "map location gps"],
  ["📬", "email mail inbox imap smtp stalwart"],
  ["📋", "list todo task checklist queue step"],
  ["👤", "user profile account employee"],
  ["💡", "plan roadmap idea brainstorm research question explain"],
  ["📦", "dependency package npm"],
  ["🔬", "debug log logs trace diagnose diagnostic monitoring"],
];

const ACTIONS: ReadonlyArray<readonly [string, string]> = [
  ["🔧", "fix repair patch resolve"],
  ["🌱", "add create implement feature support"],
  ["💅", "improve polish tweak enhance"],
  ["👀", "review rereview check verify audit judge"],
  ["🧐", "investigate explore why analyze"],
  ["🔀", "merge rebase"],
  ["⬆️", "update upgrade bump"],
  ["🗑️", "delete remove archive trash"],
];

const FALLBACKS = (
  "🦊 🐙 🦉 🐢 🦋 🐝 🦄 🐼 🦁 🐸 🦔 🦜 🐨 🐯 🦒 🦓 🐘 🦩 🐠 🐬 🌵 🌻 🌸 🍄 🌈 🍀 🍉 🍋 🍒 🍑 " +
  "🍍 🥑 🍩 🍪 🧁 🍕 🌮 🍣 ☕ 🎈 🎁 🧩 🎲 🌋 ⛵ 🎯 🧲 🔮 🧸 🎪 🏮 🛸 🦕 🦖 🐞 🦚 🐌 🦑 🦐 🐡 " +
  "🌴 🍁 🌶️ ☄️ 🏝️"
).split(" ");

function indexWords(entries: ReadonlyArray<readonly [string, string]>) {
  const byWord = new Map<string, string>();
  for (const [emoji, words] of entries) {
    for (const word of words.split(" ")) byWord.set(word, emoji);
  }
  return byWord;
}

let index: { subjects: Map<string, string>; actions: Map<string, string> } | null = null;

function lookup(byWord: ReadonlyMap<string, string>, word: string) {
  return (
    byWord.get(word) ??
    (word.endsWith("s") ? byWord.get(word.slice(0, -1)) : undefined) ??
    (word.endsWith("es") ? byWord.get(word.slice(0, -2)) : undefined) ??
    (word.endsWith("ing")
      ? (byWord.get(word.slice(0, -3)) ?? byWord.get(`${word.slice(0, -3)}e`))
      : undefined) ??
    (word.endsWith("ed")
      ? (byWord.get(word.slice(0, -2)) ?? byWord.get(word.slice(0, -1)))
      : undefined)
  );
}

function hash(text: string) {
  let value = 0x811c9dc5;
  for (let position = 0; position < text.length; position += 1) {
    value = Math.imul(value ^ text.charCodeAt(position), 0x01000193);
  }
  return value >>> 0;
}

/** An emoji for a thread from its title's words, or a stable one from its id when they say nothing. */
export function threadEmoji(thread: { readonly id: string; readonly title: string }): string {
  index ??= { subjects: indexWords(SUBJECTS), actions: indexWords(ACTIONS) };
  const words =
    thread.title
      .toLowerCase()
      .replace(/-/g, "")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  let action: string | undefined;
  for (const word of words) {
    const subject = lookup(index.subjects, word);
    if (subject !== undefined) return subject;
    action ??= lookup(index.actions, word);
  }
  return action ?? FALLBACKS[hash(thread.id) % FALLBACKS.length]!;
}
