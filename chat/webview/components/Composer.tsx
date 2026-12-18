import { useEffect, useRef, useState } from "preact/hooks";
import { features } from "../features";
import type { ComponentChildren } from "preact";
import { EFFORT_LEVELS, PERMISSION_MODE_CHOICES as MODES, type EffortLevel, type PermissionMode } from "../../../src/chat/protocol";
import { hasKeys } from "../keys";
import { post, useSession, useStore, type State } from "../store";
import { fenceFile, fileUris, filterByName, isTextLike, MAX_TEXT_BYTES } from "./composerLogic";
import { uriToPath } from "../sessionFiles";
import { Queue } from "./Queue";
import "./composer.css";

const EFFORT_LABELS: Record<EffortLevel, string> = { low: "Low", medium: "Med", high: "High", xhigh: "XHigh", max: "Max" };
const ALL_EFFORTS: EffortLevel[] = [...EFFORT_LEVELS];

const SLASH = /^\/(\S*)$/;
const MENTION = /(^|\s)([@#])([^\s@#]*)$/;
// The path token being typed in a `!` command: any word with a slash in it.
const PATH = /(?:^!\s*|\s)(\S*\/\S*)$/;
const selectRail = (state: State) => state.rail;

interface Mention {
  trigger: string;
  query: string;
  start: number;
  end: number;
}

interface Doc {
  name: string;
  text: string;
}

interface Attachment {
  mediaType: string;
  data: string;
}

function PaperclipIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
      <path d="M21 12.5l-8.5 8.5a6 6 0 0 1-8.5-8.5l9-9a4 4 0 0 1 5.7 5.7l-9 9a2 2 0 0 1-2.8-2.8l8.3-8.3" />
    </svg>
  );
}

function SendIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" aria-hidden="true">
      <path d="M12 19V5M5 12l7-7 7 7" />
    </svg>
  );
}

function Pick({ label, value, onChange, class: extra, children, text }: { label: string; value: string; onChange(value: string): void; class?: string; children: ComponentChildren; text: string }) {
  return (
    <label class={`cmp-pill${extra ? ` ${extra}` : ""}`}>
      <span class="cmp-pill-text">{text}</span>
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" aria-hidden="true">
        <path d="M6 9l6 6 6-6" />
      </svg>
      <select aria-label={label} value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        {children}
      </select>
    </label>
  );
}

function placeholder(working: boolean): string {
  const on = features();
  const tips = [on.fileMentions && "@ to add files", on.agentMentions && "# to name an agent", !working && on.shell && "! to run a shell command"].filter(Boolean);
  return [working ? "Queue a follow-up" : "Message Claude", ...tips].join(", ");
}

// Survives the composer unmounting, e.g. when the grid focuses one agent and drops the other tiles.
const unsent = new Map<string, string>();

export function Composer({ sessionId, compact }: { sessionId: string; compact?: boolean }) {
  const { meta, fileSuggestions, shells, shellHistory } = useSession(sessionId);
  const rail = useStore(selectRail);
  const [text, setText] = useState(() => unsent.get(sessionId) ?? "");
  const [images, setImages] = useState<Attachment[]>([]);
  const [files, setFiles] = useState<string[]>([]);
  const [docs, setDocs] = useState<Doc[]>([]);
  const [note, setNote] = useState("");
  const [slashOff, setSlashOff] = useState(false);
  const [mention, setMention] = useState<Mention>();
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const suggestTimer = useRef<number | undefined>(undefined);

  const working = meta?.status === "working";
  const on = features();
  const shellMode = on.shell && text.startsWith("!");
  const foreground = shells.find((run) => run.status === "running");
  const model = meta?.models.find((option) => option.value === meta.model) ?? (meta?.model ? undefined : meta?.models[0]);
  // A model missing from the list (an explicit id) still gets the control; the CLI downgrades what it can't use.
  const efforts = model ? model.efforts : meta?.models.length ? ALL_EFFORTS : [];
  const suggestions = (mention?.trigger === "@" || mention?.trigger === "/") && fileSuggestions?.query === mention.query ? fileSuggestions.files : [];
  const agents = mention?.trigger === "#" ? filterByName(rail.filter((entry) => entry.sessionId !== sessionId).map((entry) => ({ ...entry, name: entry.name ?? entry.title })), mention.query) : [];
  const slashQuery = !slashOff && on.slashCommands ? SLASH.exec(text)?.[1] : undefined;
  const commands = slashQuery === undefined ? [] : filterByName(meta?.commands ?? [], slashQuery);
  const options = commands.length ? commands.map((command) => command.name) : agents.length ? agents.map((agent) => agent.name) : suggestions;
  // While the slash or @ menu is open the textarea acts as a combobox. Preact 11's types only allow role="textbox"
  // on a textarea, so the role is set on the element directly.
  const menuOpen = options.length > 0;
  useEffect(() => {
    if (menuOpen) {
      input.current?.setAttribute("role", "combobox");
    } else {
      input.current?.removeAttribute("role");
    }
  }, [menuOpen]);
  const typed = /^\/(\S+) $/.exec(text)?.[1];
  const hint = typed ? meta?.commands?.find((command) => command.name === typed)?.argumentHint : undefined;
  const chips = files.filter((file) => text.includes(`@${file}`));
  const canSend = text.trim().length > 0 || images.length > 0 || docs.length > 0;

  useEffect(() => {
    unsent.set(sessionId, text);
  }, [sessionId, text]);

  useEffect(() => {
    const el = input.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${Math.min(el.scrollHeight, compact ? 72 : 164)}px`;
    }
  }, [text, compact]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const focused = hasKeys(root.current) && (!compact || root.current?.contains(document.activeElement));
      if (focused && (event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "e" && efforts.length) {
        event.preventDefault();
        setEffort(efforts[(efforts.indexOf(meta?.effort as EffortLevel) + 1) % efforts.length]);
      } else if (focused && foreground && event.ctrlKey && !event.metaKey && event.key.toLowerCase() === "b") {
        event.preventDefault();
        post({ type: "shell", sessionId, id: foreground.id, action: "background" });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function setEffort(effort: EffortLevel) {
    post({ type: "setEffort", sessionId, effort });
  }

  function submit() {
    if (!canSend) {
      return;
    }
    if (foreground) {
      setNote(`Wait for ${foreground.command} to finish, or press Ctrl+B to run it in the background`);
      return;
    }
    // Attachments stay for the next message: a shell command can't use them.
    if (shellMode) {
      if (text.trim() !== "!") {
        post({ type: "send", sessionId, text: text.trim() });
      }
      setText("");
      setMention(undefined);
      return;
    }
    const body = [text.trim(), ...docs.map((doc) => fenceFile(doc.name, doc.text))].filter(Boolean).join("\n\n");
    post({ type: "send", sessionId, text: body, images: images.length ? images : undefined });
    setText("");
    setDocs([]);
    setNote("");
    setImages([]);
    setFiles([]);
    setMention(undefined);
  }

  function updateMention(value: string, caret: number) {
    if (on.shell && value.startsWith("!")) {
      const token = PATH.exec(value.slice(0, caret))?.[1];
      setMention(token ? { trigger: "/", query: token, start: caret - token.length, end: caret } : undefined);
      setActive(0);
      window.clearTimeout(suggestTimer.current);
      if (token) {
        suggestTimer.current = window.setTimeout(() => post({ type: "pathSuggestions", sessionId, query: token }), 120);
      }
      return;
    }
    const match = MENTION.exec(value.slice(0, caret));
    if (!match || (match[2] === "@" ? !on.fileMentions : !on.agentMentions)) {
      setMention(undefined);
      return;
    }
    const [, , trigger, query] = match;
    setMention({ trigger, query, start: caret - query.length - 1, end: caret });
    setActive(0);
    window.clearTimeout(suggestTimer.current);
    if (trigger === "#") {
      return;
    }
    suggestTimer.current = window.setTimeout(() => post({ type: "fileSuggestions", sessionId, query }), 120);
  }

  function pickCommand(name: string) {
    setText(`/${name} `);
    requestAnimationFrame(() => input.current?.focus());
  }

  function addPaths(paths: string[]) {
    const mentions = paths.map((path) => `@${path} `).join("");
    setText((current) => `${current && !/\s$/.test(current) ? `${current} ` : current}${mentions}`);
    setFiles((current) => [...new Set([...current, ...paths])]);
  }

  async function addTextFiles(list: File[]) {
    for (const file of list) {
      if (!isTextLike(file)) {
        setNote(`Can't attach ${file.name}: only text and images`);
      } else if (file.size > MAX_TEXT_BYTES) {
        setNote(`Can't attach ${file.name}: over 200 KB`);
      } else {
        const content = await file.text();
        setDocs((current) => [...current, { name: file.name, text: content }]);
      }
    }
  }

  function attachImage(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      setImages((current) => [...current, { mediaType: file.type, data: url.slice(url.indexOf(",") + 1) }]);
    };
    reader.readAsDataURL(file);
  }

  function takeFiles(data: DataTransfer | null, event: Event) {
    if (!data) {
      return;
    }
    const paths = fileUris(data.getData("text/uri-list"))
      .map((uri) => uriToPath(uri, meta?.cwd ?? ""))
      .filter((path): path is string => Boolean(path));
    const dropped = [...data.files];
    if (!paths.length && !dropped.length) {
      return;
    }
    event.preventDefault();
    if (paths.length) {
      addPaths(paths);
      return;
    }
    setNote("");
    dropped.filter((file) => file.type.startsWith("image/")).forEach(attachImage);
    void addTextFiles(dropped.filter((file) => !file.type.startsWith("image/")));
  }

  function choose(index: number) {
    if (commands.length) {
      pickCommand(commands[index].name);
    } else if (agents.length) {
      insertMention(`#"${agents[index].name}" `);
    } else {
      pick(suggestions[index]);
    }
  }

  function pick(path: string) {
    if (mention?.trigger === "/") {
      insertMention(path.endsWith("/") ? path : `${path} `);
      return;
    }
    insertMention(`@${path} `);
    setFiles((current) => [...new Set([...current, path])]);
  }

  function insertMention(insert: string) {
    if (!mention) {
      return;
    }
    setText(text.slice(0, mention.start) + insert + text.slice(mention.end));
    setMention(undefined);
    const caret = mention.start + insert.length;
    requestAnimationFrame(() => {
      input.current?.focus();
      input.current?.setSelectionRange(caret, caret);
    });
  }

  function removeFile(path: string) {
    setText(text.replace(`@${path} `, "").replace(`@${path}`, ""));
  }

  function addMention() {
    const el = input.current;
    const value = text && !/\s$/.test(text) ? `${text} @` : `${text}@`;
    setText(value);
    updateMention(value, value.length);
    el?.focus();
  }

  function onKeyDown(event: KeyboardEvent) {
    if (options.length) {
      const move = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
      if (move) {
        event.preventDefault();
        setActive((active + move + options.length) % options.length);
        return;
      }
      if ((event.key === "Enter" || event.key === "Tab") && !event.isComposing) {
        event.preventDefault();
        choose(options[active] ? active : 0);
        return;
      }
    }
    if (shellMode && event.key === "Tab" && !event.shiftKey) {
      event.preventDefault();
      const typed = text.slice(1).trimStart();
      const match = shellHistory.find((command) => command.startsWith(typed) && command !== typed);
      if (match) {
        setText(`!${match}`);
      }
      return;
    }
    if (event.key === "Escape") {
      if (commands.length) {
        setSlashOff(true);
      } else if (mention) {
        setMention(undefined);
      } else if (foreground) {
        post({ type: "shell", sessionId, id: foreground.id, action: "stop" });
      } else if (text === "!") {
        setText("");
      } else if (working) {
        post({ type: "interrupt", sessionId });
      }
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      submit();
    }
  }

  function onPaste(event: ClipboardEvent) {
    takeFiles(event.clipboardData, event);
  }

  const modes = MODES.some((mode) => mode.value === meta?.permissionMode) || !meta ? MODES : [...MODES, { value: meta.permissionMode, label: meta.permissionMode }];
  const modeLabel = modes.find((mode) => mode.value === meta?.permissionMode)?.label;
  const models = meta ? (model || !meta.model ? meta.models : [...meta.models, { value: meta.model, displayName: meta.model, efforts: [] }]) : [];

  return (
    <div class="chat-composer" ref={root} data-compact={compact ? "true" : undefined}>
      <Queue sessionId={sessionId} />
      <div class="cmp-box" data-shell={shellMode ? "true" : undefined}>
        {commands.length > 0 && (
          <div class="cmp-suggest" role="listbox" aria-label="Commands">
            {commands.map((command, index) => (
              <div
                key={command.name}
                id={`cmp-${sessionId}-opt-${index}`}
                role="option"
                aria-selected={index === active}
                class={`cmp-option cmp-command${index === active ? " active" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pickCommand(command.name);
                }}
                onMouseEnter={() => setActive(index)}
              >
                <span class="mono">/{command.name}</span>
                {command.argumentHint && <span class="cmp-hint mono">{command.argumentHint}</span>}
                <span class="cmp-desc">{command.description}</span>
              </div>
            ))}
          </div>
        )}
        {commands.length === 0 && agents.length > 0 && (
          <div class="cmp-suggest" role="listbox" aria-label="Agents">
            {agents.map((agent, index) => (
              <div
                key={agent.sessionId}
                id={`cmp-${sessionId}-opt-${index}`}
                role="option"
                aria-selected={index === active}
                class={`cmp-option cmp-command${index === active ? " active" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  choose(index);
                }}
                onMouseEnter={() => setActive(index)}
              >
                <span>#{agent.name}</span>
                <span class="cmp-desc">{agent.repo}</span>
              </div>
            ))}
          </div>
        )}
        {commands.length === 0 && agents.length === 0 && suggestions.length > 0 && (
          <div class="cmp-suggest" role="listbox" aria-label="Files">
            {suggestions.map((file, index) => (
              <div
                key={file}
                id={`cmp-${sessionId}-opt-${index}`}
                role="option"
                aria-selected={index === active}
                class={`cmp-option mono${index === active ? " active" : ""}`}
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(file);
                }}
                onMouseEnter={() => setActive(index)}
              >
                {file}
              </div>
            ))}
          </div>
        )}
        {(chips.length > 0 || images.length > 0 || docs.length > 0) && (
          <div class="cmp-chips">
            {chips.map((file) => (
              <span class="cmp-chip mono" key={file}>
                {file.split(/[\\/]/).pop()}
                <button type="button" class="ghost" aria-label={`Remove ${file}`} onClick={() => removeFile(file)}>
                  ×
                </button>
              </span>
            ))}
            {docs.map((doc, index) => (
              <span class="cmp-chip mono" key={`${doc.name}:${index}`} title={`${doc.text.length} characters`}>
                {doc.name}
                <button type="button" class="ghost" aria-label={`Remove ${doc.name}`} onClick={() => setDocs(docs.filter((_, at) => at !== index))}>
                  ×
                </button>
              </span>
            ))}
            {images.map((image, index) => (
              <span class="cmp-chip cmp-image" key={index}>
                <img src={`data:${image.mediaType};base64,${image.data}`} alt={`Pasted image ${index + 1}`} />
                <button type="button" class="ghost" aria-label={`Remove image ${index + 1}`} onClick={() => setImages(images.filter((_, at) => at !== index))}>
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
        {note && (
          <div class="cmp-note" role="status">
            {note}
          </div>
        )}
        <label for={`cmp-${sessionId}`} class="sr-only">
          Message Claude
        </label>
        <textarea
          id={`cmp-${sessionId}`}
          ref={input}
          class="cmp-input"
          rows={compact ? 1 : 2}
          value={text}
          placeholder={hint ? hint : foreground ? `Running ${foreground.command}: Esc to stop, Ctrl+B to run in the background` : placeholder(working)}
          aria-expanded={options.length ? true : undefined}
          aria-activedescendant={options.length ? `cmp-${sessionId}-opt-${active}` : undefined}
          onInput={(event) => {
            const el = event.currentTarget;
            setText(el.value);
            setSlashOff(false);
            setActive(0);
            setNote("");
            updateMention(el.value, el.selectionStart);
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          onDrop={(event) => takeFiles(event.dataTransfer, event)}
          onDragOver={(event) => event.dataTransfer?.types.includes("Files") && event.preventDefault()}
        />
        <div class="cmp-bar">
          {on.fileMentions && (
            <button type="button" class="ghost cmp-icon" aria-label="Add file" onClick={addMention}>
              <PaperclipIcon />
            </button>
          )}
          {meta && (
            <>
              {on.permissionModes && <Pick label="Permission mode" text={modeLabel ?? meta.permissionMode} value={meta.permissionMode} onChange={(value) => post({ type: "setPermissionMode", sessionId, mode: value as PermissionMode })}>
                {modes.map((mode) => (
                  <option key={mode.value} value={mode.value}>
                    {mode.label}
                  </option>
                ))}
              </Pick>}
              {on.modelPicker && <Pick label="Model" text={models.find((option) => option.value === meta.model)?.displayName ?? meta.model ?? "Model"} value={meta.model ?? ""} onChange={(value) => post({ type: "setModel", sessionId, model: value })}>
                {models.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.displayName}
                  </option>
                ))}
              </Pick>}
            </>
          )}
          {efforts.length > 0 && (
            <div class="cmp-effort" role="radiogroup" aria-label="Effort" title="Cmd/Ctrl+Shift+E to cycle">
              {!compact && <span class="cmp-effort-label">Effort</span>}
              {efforts.map((effort) => (
                <button key={effort} type="button" role="radio" aria-checked={effort === meta?.effort} class={effort === meta?.effort ? "on" : ""} onClick={() => setEffort(effort)}>
                  {EFFORT_LABELS[effort]}
                </button>
              ))}
            </div>
          )}
          <div class="cmp-end">
            {working && (
              <button type="button" class="cmp-stop" aria-label="Stop (Esc)" title="Stop (Esc)" onClick={() => post({ type: "interrupt", sessionId })}>
                <span />
              </button>
            )}
            {(canSend || !working) && (
              <button type="button" class="primary cmp-send" aria-label="Send" disabled={!canSend} onClick={submit}>
                <SendIcon />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
