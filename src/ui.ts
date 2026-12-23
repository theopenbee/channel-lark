import type { Button, UIBlock, UIField, UIMessage, UIPart, UIState } from "@theopenbee/channel-sdk";

type JsonObject = Record<string, unknown>;

export const MAX_CARD_BYTES = 28_000;
const MAX_ELEMENTS = 180;
const MAX_CHARTS = 5;
const MAX_SLIDER_OPTIONS = 20;

export interface UICardOptions {
  scope: string;
  chatType: string;
  language: string;
  buttons?: Button[];
  note?: string;
}

export interface UICardAction {
  messageId: string;
  blockId: string;
  action: "check" | "submit";
  item: number;
  scope: string;
  chatType: string;
}

interface Labels {
  submit: string;
  submitted: string;
  yes: string;
  no: string;
  unit: string;
}

function labels(language: string): Labels {
  return language === "zh"
    ? { submit: "提交", submitted: "已提交", yes: "是", no: "否", unit: "单位：" }
    : { submit: "Submit", submitted: "Submitted", yes: "Yes", no: "No", unit: "Unit: " };
}

function plain(content: string): JsonObject {
  return { tag: "plain_text", content };
}

function md(content: string, extra: JsonObject = {}): JsonObject {
  return { tag: "markdown", content, ...extra };
}

function escapeMd(text: string): string {
  return text.replace(/([\\*_~`[\]<>])/g, "\\$1");
}

function grey(text: string): string {
  return `<font color='grey'>${escapeMd(text)}</font>`;
}

function number(v: number): string {
  return Number.isInteger(v) ? String(v) : String(Number(v.toFixed(6)));
}

function withUnit(v: string, unit?: string): string {
  return unit ? `${v} ${unit}` : v;
}

function title(block: UIBlock): JsonObject[] {
  return block.title ? [md(`**${escapeMd(block.title)}**`)] : [];
}

function actionValue(msgId: string, blockId: string, action: "check" | "submit", opts: UICardOptions, item?: number): JsonObject {
  const value: JsonObject = { openbee: 2, m: msgId, b: blockId, a: action, scope: opts.scope, chat_type: opts.chatType };
  if (item !== undefined) value.i = item;
  return value;
}

function chartSpec(block: UIBlock, l: Labels): JsonObject {
  const labels = block.labels ?? [];
  const series = block.series ?? [];
  const spec: JsonObject = {};
  if (block.chart === "pie") {
    const values = labels.map((x, i) => ({ x, y: series[0]?.values[i] ?? 0 }));
    Object.assign(spec, {
      type: "pie",
      data: { values },
      categoryField: "x",
      valueField: "y",
      innerRadius: 0.55,
      outerRadius: 0.85,
      label: { visible: true },
      legends: { visible: true, orient: "bottom" },
    });
  } else {
    const values = series.flatMap((s, si) => labels.map((x, i) => ({ x, y: s.values[i] ?? 0, s: s.name || `#${si + 1}` })));
    Object.assign(spec, {
      type: block.chart === "line" ? "line" : "bar",
      data: { values },
      xField: "x",
      yField: "y",
      seriesField: "s",
      legends: { visible: series.length > 1, orient: "bottom" },
    });
  }
  const title: JsonObject = {};
  if (block.title) title.text = block.title;
  if (block.unit) title.subtext = l.unit + block.unit;
  if (Object.keys(title).length) spec.title = title;
  return spec;
}

function chart(block: UIBlock, l: Labels): JsonObject[] {
  return [{ tag: "chart", aspect_ratio: block.chart === "pie" ? "4:3" : "16:9", chart_spec: chartSpec(block, l) }];
}

function steps(block: UIBlock): JsonObject[] {
  const lines = (block.steps ?? []).map((s, i) => {
    const head = `**${i + 1}. ${escapeMd(s.title)}**`;
    return s.body ? `${head}\n${s.body}` : head;
  });
  return [...title(block), md(lines.join("\n\n"))];
}

function rows<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function grid(columns: JsonObject[][], size: number): JsonObject[] {
  return rows(columns, size).map((row) => ({
    tag: "column_set",
    horizontal_spacing: "8px",
    columns: Array.from({ length: size }, (_, i) => ({
      tag: "column",
      width: "weighted",
      weight: 1,
      vertical_spacing: "4px",
      ...(row[i] ? { background_style: "grey-50", padding: "8px 10px" } : {}),
      elements: row[i] ?? [],
    })),
  }));
}

function cards(block: UIBlock): JsonObject[] {
  const columns = (block.cards ?? []).map((c) => {
    const lines = [`**${escapeMd(c.title)}**`];
    const meta = [c.subtitle, c.tag].filter(Boolean).join(" · ");
    if (meta) lines.push(grey(meta));
    if (c.body) lines.push(c.body);
    if (c.url) lines.push(`[${escapeMd(c.url)}](${c.url})`);
    return [md(lines.join("\n"))];
  });
  return [...title(block), ...grid(columns, 2)];
}

function colorStyles(block: UIBlock): Record<string, JsonObject> {
  const out: Record<string, JsonObject> = {};
  (block.colors ?? []).forEach((c, i) => {
    const rgba = hexToRgba(c.hex);
    out[colorKey(block, i)] = { light_mode: rgba, dark_mode: rgba };
  });
  return out;
}

function colorKey(block: UIBlock, i: number): string {
  return `ob_${(block.id || "c").replace(/[^a-z0-9]/gi, "")}_${i}`;
}

export function hexToRgba(hex: string): string {
  let h = hex.replace("#", "");
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  const n = parseInt(h, 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},1)`;
}

function swatches(block: UIBlock, keyOf: (i: number) => string): JsonObject[] {
  const columns = (block.colors ?? []).map((c, i) => {
    const lines = [`<font color='${keyOf(i)}'>■■■</font>`];
    if (c.name) lines.push(`**${escapeMd(c.name)}**`);
    lines.push(`\`${c.hex.toUpperCase()}\``);
    if (c.note) lines.push(grey(c.note));
    return [md(lines.join("\n"))];
  });
  return [...title(block), ...grid(columns, 3)];
}

function toneColor(tone?: string): string {
  if (tone === "positive") return "green";
  if (tone === "negative") return "red";
  return "grey";
}

function metrics(block: UIBlock): JsonObject[] {
  const columns = (block.metrics ?? []).map((m) => {
    const out = [md(grey(m.label)), md(`**${escapeMd(String(m.value))}**`, { text_size: "heading" })];
    const extra = [m.change ? `<font color='${toneColor(m.tone)}'>${escapeMd(m.change)}</font>` : "", m.note ? grey(m.note) : ""]
      .filter(Boolean)
      .join(" ");
    if (extra) out.push(md(extra));
    return out;
  });
  const size = columns.length === 4 ? 2 : Math.min(3, Math.max(columns.length, 1));
  return [...title(block), ...grid(columns, size)];
}

function checklist(block: UIBlock, state: UIState | undefined, msgId: string, opts: UICardOptions): JsonObject[] {
  const items = block.items ?? [];
  const marks = state?.checked?.length === items.length ? state.checked : items.map((it) => Boolean(it.checked));
  return [
    ...title(block),
    ...items.map((it, i) => ({
      tag: "checker",
      name: `c_${block.id}_${i}`,
      checked: marks[i],
      text: plain(it.label),
      behaviors: [{ type: "callback", value: actionValue(msgId, block.id ?? "", "check", opts, i) }],
    })),
  ];
}

function fieldLabel(f: UIField, l: Labels): JsonObject {
  let text = `**${escapeMd(f.label)}**`;
  if (f.unit && (f.input === "number" || f.input === "slider")) text += ` ${grey(f.unit)}`;
  if (f.required) text += ` <font color='red'>*</font>`;
  return md(text);
}

function sliderOptions(f: UIField): string[] | undefined {
  const min = f.min ?? 0;
  const max = f.max ?? 100;
  const step = f.step && f.step > 0 ? f.step : 1;
  const count = Math.floor((max - min) / step + 1e-9) + 1;
  if (count < 1 || count > MAX_SLIDER_OPTIONS) return undefined;
  return Array.from({ length: count }, (_, i) => number(min + i * step));
}

function rangeHint(f: UIField): string {
  if (f.min !== undefined && f.max !== undefined) return `${number(f.min)} – ${number(f.max)}`;
  if (f.min !== undefined) return `≥ ${number(f.min)}`;
  if (f.max !== undefined) return `≤ ${number(f.max)}`;
  return "";
}

function select(name: string, options: string[], initial: string | undefined, f: UIField, display?: (o: string) => string): JsonObject {
  const el: JsonObject = {
    tag: "select_static",
    name,
    width: "fill",
    options: options.map((o) => ({ text: plain(display ? display(o) : o), value: o })),
  };
  if (f.placeholder) el.placeholder = plain(f.placeholder);
  if (initial && options.includes(initial)) el.initial_option = initial;
  if (f.required) el.required = true;
  return el;
}

function input(f: UIField, placeholder: string): JsonObject {
  const el: JsonObject = { tag: "input", name: f.name, width: "fill", max_length: 1000 };
  if (placeholder) el.placeholder = plain(placeholder);
  if (f.value) el.default_value = f.value;
  if (f.required) el.required = true;
  return el;
}

function fieldControl(f: UIField, l: Labels): JsonObject {
  switch (f.input) {
    case "select":
      return select(f.name, f.options ?? [], f.value, f);
    case "toggle":
      return { tag: "checker", name: f.name, checked: f.value === "true", text: plain(f.placeholder || f.label) };
    case "slider": {
      const options = sliderOptions(f);
      if (options) return select(f.name, options, f.value || options[0], f, (o) => withUnit(o, f.unit));
      return input(f, f.placeholder || rangeHint(f));
    }
    case "number":
      return input(f, f.placeholder || rangeHint(f));
    default:
      return input(f, f.placeholder ?? "");
  }
}

function submittedValue(f: UIField, values: Record<string, string>, l: Labels): string {
  const v = values[f.name] ?? "";
  if (f.input === "toggle") return v === "true" ? l.yes : l.no;
  if (v && (f.input === "number" || f.input === "slider")) return withUnit(v, f.unit);
  return v;
}

function form(block: UIBlock, state: UIState | undefined, msgId: string, opts: UICardOptions, l: Labels): JsonObject[] {
  const fields = block.fields ?? [];
  if (state?.values) {
    const values = state.values;
    const lines = fields
      .map((f) => [f, submittedValue(f, values, l)] as const)
      .filter(([, v]) => v)
      .map(([f, v]) => `- ${escapeMd(f.label)}: ${escapeMd(v)}`);
    return [...title(block), ...(lines.length ? [md(lines.join("\n"))] : []), md(grey(`✓ ${l.submitted}`))];
  }
  const elements: JsonObject[] = [...title(block)];
  for (const f of fields) {
    if (f.input !== "toggle") elements.push(fieldLabel(f, l));
    elements.push(fieldControl(f, l));
  }
  elements.push({
    tag: "button",
    name: `s_${block.id}`,
    text: plain(block.submit || l.submit),
    type: "primary",
    form_action_type: "submit",
    behaviors: [{ type: "callback", value: actionValue(msgId, block.id ?? "", "submit", opts) }],
  });
  return [{ tag: "form", name: `f_${block.id}`, elements }];
}

function fallback(part: UIPart): JsonObject[] {
  return part.text ? [md(part.text)] : [];
}

function countElements(elements: JsonObject[]): number {
  let n = 0;
  const walk = (value: unknown) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === "object") {
      const obj = value as JsonObject;
      if (typeof obj.tag === "string" && obj.tag !== "plain_text") n++;
      for (const key of ["elements", "columns"]) if (key in obj) walk(obj[key]);
    }
  };
  walk(elements);
  return n;
}

export function buttonColumns(buttons: Button[], scope: string, chatType: string): JsonObject {
  return {
    tag: "column_set",
    flex_mode: "flow",
    horizontal_spacing: "8px",
    columns: buttons.map((b) => ({
      tag: "column",
      width: "auto",
      elements: [
        {
          tag: "button",
          text: plain(b.label),
          type: b.style === "danger" ? "danger" : "default",
          behaviors: [{ type: "callback", value: { openbee: 1, label: b.label, text: b.text, scope, chat_type: chatType } }],
        },
      ],
    })),
  };
}

export function buildUICard(ui: UIMessage, opts: UICardOptions): JsonObject | undefined {
  const l = labels(opts.language);
  const elements: JsonObject[] = [];
  const colors: Record<string, JsonObject> = {};
  let charts = 0;
  for (const part of ui.parts) {
    const block = part.block;
    if (!block) {
      elements.push(...fallback(part));
      continue;
    }
    switch (block.type) {
      case "chart":
        if (charts++ < MAX_CHARTS) elements.push(...chart(block, l));
        else elements.push(...fallback(part));
        break;
      case "steps":
        elements.push(...steps(block));
        break;
      case "cards":
        elements.push(...cards(block));
        break;
      case "swatches": {
        const styles = colorStyles(block);
        Object.assign(colors, styles);
        elements.push(...swatches(block, (i) => colorKey(block, i)));
        break;
      }
      case "metrics":
        elements.push(...metrics(block));
        break;
      case "checklist":
        elements.push(...(block.id ? checklist(block, part.state, ui.message_id, opts) : fallback(part)));
        break;
      case "form":
        elements.push(...(block.id ? form(block, part.state, ui.message_id, opts, l) : fallback(part)));
        break;
      default:
        elements.push(...fallback(part));
    }
  }
  if (opts.note) elements.push({ tag: "div", text: { tag: "plain_text", content: opts.note, text_color: "grey", text_size: "notation" } });
  else if (opts.buttons?.length) elements.push(buttonColumns(opts.buttons, opts.scope, opts.chatType));
  const config: JsonObject = { update_multi: true, width_mode: "fill" };
  if (Object.keys(colors).length) config.style = { color: colors };
  const card = { schema: "2.0", config, body: { elements } };
  if (countElements(elements) > MAX_ELEMENTS || Buffer.byteLength(JSON.stringify(card)) > MAX_CARD_BYTES) return undefined;
  return card;
}

export function parseUIAction(value: unknown): UICardAction | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const v = value as JsonObject;
  if (v.openbee !== 2) return undefined;
  const { m, b, a, i, scope, chat_type } = v;
  if (typeof m !== "string" || !m || typeof b !== "string" || !b) return undefined;
  if (a !== "check" && a !== "submit") return undefined;
  if (typeof scope !== "string" || !scope || typeof chat_type !== "string") return undefined;
  const item = typeof i === "number" && Number.isInteger(i) && i >= 0 ? i : -1;
  if (a === "check" && item < 0) return undefined;
  return { messageId: m, blockId: b, action: a, item, scope, chatType: chat_type };
}

export function formValues(raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as JsonObject)) {
    if (typeof v === "boolean") out[k] = v ? "true" : "false";
    else if (Array.isArray(v)) out[k] = v.map(String).join(",");
    else if (v !== null && v !== undefined) out[k] = String(v);
  }
  return out;
}

function fieldProblem(language: string, message: string, block: UIBlock | undefined): string | undefined {
  for (const f of block?.fields ?? []) {
    if (!message.startsWith(`${f.name} `)) continue;
    const problem = message.slice(f.name.length + 1);
    const range = rangeHint(f);
    if (language !== "zh") return `${f.label} ${problem}${problem === "is out of range" && range ? ` (${range})` : ""}`;
    if (problem === "is required") return `请填写「${f.label}」`;
    if (problem === "is out of range") return `「${f.label}」超出范围${range ? `（${range}）` : ""}`;
    if (problem === "is not a number") return `「${f.label}」需要填数字`;
    if (problem === "is not one of the options") return `「${f.label}」不是可选的值`;
    return `「${f.label}」${problem}`;
  }
  return undefined;
}

export function uiErrorText(language: string, code: number | undefined, message: string, block?: UIBlock): string {
  const zh = language === "zh";
  switch (code) {
    case -32005:
      return zh ? "这个表单已经提交过了" : "This form was already submitted";
    case -32004:
      return zh ? "这条消息已失效" : "This message is no longer available";
    case -32602: {
      const problem = fieldProblem(language, message, block) ?? message;
      return zh ? `提交失败：${problem}` : `Not sent: ${problem}`;
    }
  }
  return zh ? "操作失败，请稍后再试" : "Something went wrong, please try again";
}
