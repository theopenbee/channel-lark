import { test } from "node:test";
import assert from "node:assert/strict";

import { buildUICard, formValues, hexToRgba, parseUIAction, uiErrorText } from "../dist/ui.js";
import { APP_ID, APP_SECRET, cardActionEvent, startFakeFeishu } from "./fake-feishu.mjs";
import { sendRequest, startChannel, waitUntil } from "./harness.mjs";

const opts = { scope: "ou_user", chatType: "group", language: "en" };

const checklist = { type: "checklist", id: "b1", title: "Pack", items: [{ label: "Passport" }, { label: "Charger", checked: true }] };
const form = {
  type: "form",
  id: "b2",
  title: "Trip",
  submit: "Book",
  fields: [
    { name: "city", label: "City", input: "text", required: true, placeholder: "Paris" },
    { name: "nights", label: "Nights", input: "slider", min: 1, max: 3, unit: "nights", value: "2" },
    { name: "wide", label: "Width", input: "slider", min: 0, max: 1000 },
    { name: "budget", label: "Budget", input: "number", min: 100, max: 500, unit: "$" },
    { name: "room", label: "Room", input: "select", options: ["Double", "Twin"] },
    { name: "breakfast", label: "Breakfast", input: "toggle" },
  ],
};

function ui(...parts) {
  return { message_id: "m1", parts };
}

function walk(elements, out = []) {
  for (const el of elements) {
    out.push(el);
    if (el.elements) walk(el.elements, out);
    if (el.columns) walk(el.columns, out);
  }
  return out;
}

function tags(card) {
  return walk(card.body.elements).map((e) => e.tag);
}

test("text parts become markdown and the card is JSON 2.0", () => {
  const card = buildUICard(ui({ text: "Hello **there**" }), opts);
  assert.equal(card.schema, "2.0");
  assert.equal(card.config.update_multi, true);
  assert.deepEqual(card.body.elements, [{ tag: "markdown", content: "Hello **there**" }]);
});

test("charts use the native chart element", () => {
  const bar = { type: "chart", chart: "bar", title: "Revenue", unit: "$", labels: ["Q1", "Q2"], series: [{ values: [1, 2] }] };
  const line = { type: "chart", chart: "line", labels: ["Mon", "Tue"], series: [{ name: "Web", values: [3, 4] }, { name: "App", values: [5, 6] }] };
  const pie = { type: "chart", chart: "pie", labels: ["Rent", "Food"], series: [{ values: [7, 8] }] };
  const card = buildUICard(ui({ block: bar, text: "x" }, { block: line, text: "x" }, { block: pie, text: "x" }), opts);
  const [b, l, p] = card.body.elements;
  assert.equal(b.tag, "chart");
  assert.equal(b.chart_spec.type, "bar");
  assert.deepEqual(b.chart_spec.data.values, [{ x: "Q1", y: 1, s: "#1" }, { x: "Q2", y: 2, s: "#1" }]);
  assert.deepEqual(b.chart_spec.title, { text: "Revenue", subtext: "Unit: $" });
  assert.equal(b.chart_spec.legends.visible, false);
  assert.equal(l.chart_spec.type, "line");
  assert.equal(l.chart_spec.data.values.length, 4);
  assert.equal(l.chart_spec.legends.visible, true);
  assert.equal(p.chart_spec.type, "pie");
  assert.deepEqual(p.chart_spec.data.values, [{ x: "Rent", y: 7 }, { x: "Food", y: 8 }]);
  assert.equal(p.chart_spec.categoryField, "x");
});

test("more than five charts fall back to their text", () => {
  const chart = { type: "chart", chart: "bar", labels: ["a"], series: [{ values: [1] }] };
  const parts = Array.from({ length: 6 }, (_, i) => ({ block: chart, text: `chart ${i}` }));
  const card = buildUICard(ui(...parts), opts);
  assert.deepEqual(card.body.elements.map((e) => e.tag), ["chart", "chart", "chart", "chart", "chart", "markdown"]);
  assert.equal(card.body.elements[5].content, "chart 5");
});

test("steps, cards, metrics and swatches render as markdown in columns", () => {
  const card = buildUICard(
    ui(
      { block: { type: "steps", steps: [{ title: "Download", body: "Get it." }, { title: "Open" }] }, text: "x" },
      { block: { type: "cards", cards: [{ title: "A", subtitle: "s", tag: "t", body: "b", url: "https://a.example" }, { title: "B" }, { title: "C" }] }, text: "x" },
      { block: { type: "metrics", metrics: [{ label: "Users", value: "42", change: "+3%", tone: "positive" }] }, text: "x" },
      { block: { type: "swatches", colors: [{ name: "Honey", hex: "#F5B700" }, { hex: "#abc", note: "n" }] }, text: "x" },
    ),
    opts,
  );
  const [stepsEl, cardsRow1, cardsRow2, metricsRow, swatchRow] = card.body.elements;
  assert.equal(stepsEl.content, "**1. Download**\nGet it.\n\n**2. Open**");
  assert.equal(cardsRow1.tag, "column_set");
  assert.equal(cardsRow1.columns.length, 2);
  assert.match(cardsRow1.columns[0].elements[0].content, /\*\*A\*\*\n<font color='grey'>s · t<\/font>\nb\n\[https:\/\/a\.example\]\(https:\/\/a\.example\)/);
  assert.equal(cardsRow2.columns[1].elements.length, 0);
  assert.equal(metricsRow.columns[0].elements[1].content, "**42**");
  assert.equal(metricsRow.columns[0].elements[2].content, "<font color='green'>+3%</font>");
  const keys = Object.keys(card.config.style.color);
  assert.equal(keys.length, 2);
  assert.deepEqual(card.config.style.color[keys[0]], { light_mode: "rgba(245,183,0,1)", dark_mode: "rgba(245,183,0,1)" });
  assert.match(swatchRow.columns[0].elements[0].content, new RegExp(`<font color='${keys[0]}'>`));
  assert.match(swatchRow.columns[1].elements[0].content, /`#ABC`/);
  assert.equal(hexToRgba("#abc"), "rgba(170,187,204,1)");
});

test("a checklist is one checker per item with a callback", () => {
  const card = buildUICard(ui({ block: checklist, text: "x" }), opts);
  const checkers = card.body.elements.filter((e) => e.tag === "checker");
  assert.deepEqual(
    checkers.map((c) => c.checked),
    [false, true],
  );
  assert.deepEqual(checkers[1].behaviors, [
    { type: "callback", value: { openbee: 2, m: "m1", b: "b1", a: "check", scope: "ou_user", chat_type: "group", i: 1 } },
  ]);
  const stated = buildUICard(ui({ block: checklist, text: "x", state: { checked: [true, false] } }), opts);
  assert.deepEqual(
    stated.body.elements.filter((e) => e.tag === "checker").map((c) => c.checked),
    [true, false],
  );
});

test("a form maps every input and submits with a callback", () => {
  const card = buildUICard(ui({ block: form, text: "x" }), opts);
  const [formEl] = card.body.elements;
  assert.equal(formEl.tag, "form");
  const controls = Object.fromEntries(formEl.elements.filter((e) => e.name).map((e) => [e.name, e]));
  assert.equal(controls.city.tag, "input");
  assert.equal(controls.city.required, true);
  assert.equal(controls.nights.tag, "select_static");
  assert.deepEqual(
    controls.nights.options.map((o) => [o.value, o.text.content]),
    [
      ["1", "1 nights"],
      ["2", "2 nights"],
      ["3", "3 nights"],
    ],
  );
  assert.equal(controls.nights.initial_option, "2");
  assert.equal(controls.wide.tag, "input");
  assert.equal(controls.wide.placeholder.content, "0 – 1000");
  assert.equal(controls.budget.placeholder.content, "100 – 500");
  assert.equal(controls.room.tag, "select_static");
  assert.equal(controls.breakfast.tag, "checker");
  const submit = controls.s_b2;
  assert.equal(submit.form_action_type, "submit");
  assert.equal(submit.text.content, "Book");
  assert.deepEqual(submit.behaviors[0].value, { openbee: 2, m: "m1", b: "b2", a: "submit", scope: "ou_user", chat_type: "group" });
  assert.ok(formEl.elements.some((e) => e.tag === "markdown" && e.content.includes("**City** <font color='red'>*</font>")));
  assert.ok(formEl.elements.some((e) => e.tag === "markdown" && e.content === "**Budget** <font color='grey'>$ · 100 – 500</font>"));
  assert.ok(formEl.elements.some((e) => e.tag === "markdown" && e.content === "**Nights** <font color='grey'>nights</font>"));
  assert.ok(formEl.elements.some((e) => e.tag === "markdown" && e.content === "**Width** <font color='grey'>0 – 1000</font>"));
});

test("a submitted form shows its values read-only", () => {
  const values = { city: "Paris", nights: "2", wide: "", budget: "300", room: "Twin", breakfast: "true" };
  const card = buildUICard(ui({ block: form, text: "x", state: { values } }), { ...opts, language: "zh" });
  assert.ok(!tags(card).includes("form"));
  const text = card.body.elements.map((e) => e.content).join("\n");
  assert.match(text, /- City: Paris\n- Nights: 2 nights\n- Budget: 300 \$\n- Room: Twin\n- Breakfast: 是/);
  assert.match(text, /✓ 已提交/);
});

test("option buttons follow the components, or the answer note once answered", () => {
  const buttons = [{ label: "Yes", text: "yes" }];
  const card = buildUICard(ui({ text: "Go?" }), { ...opts, buttons });
  assert.equal(card.body.elements[1].tag, "column_set");
  assert.equal(card.body.elements[1].columns[0].elements[0].behaviors[0].value.openbee, 1);
  const answered = buildUICard(ui({ text: "Go?" }), { ...opts, buttons, note: "Selected: Yes" });
  assert.equal(answered.body.elements[1].tag, "div");
  assert.equal(answered.body.elements[1].text.content, "Selected: Yes");
});

test("cards too large for Feishu are refused", () => {
  const big = { type: "cards", cards: Array.from({ length: 12 }, (_, i) => ({ title: `T${i}`, body: "x".repeat(2000) })) };
  assert.equal(buildUICard(ui({ block: big, text: "x" }, { block: big, text: "x" }), opts), undefined);
});

test("parseUIAction accepts only openbee component callbacks", () => {
  assert.deepEqual(parseUIAction({ openbee: 2, m: "m1", b: "b1", a: "check", i: 2, scope: "ou", chat_type: "p2p" }), {
    messageId: "m1",
    blockId: "b1",
    action: "check",
    item: 2,
    scope: "ou",
    chatType: "p2p",
  });
  assert.equal(parseUIAction({ openbee: 2, m: "m1", b: "b2", a: "submit", scope: "ou", chat_type: "" }).action, "submit");
  for (const bad of [
    undefined,
    "x",
    { openbee: 1, m: "m1", b: "b1", a: "check", i: 0, scope: "ou", chat_type: "" },
    { openbee: 2, m: "m1", b: "b1", a: "check", scope: "ou", chat_type: "" },
    { openbee: 2, m: "m1", b: "b1", a: "tap", scope: "ou", chat_type: "" },
    { openbee: 2, m: "", b: "b1", a: "submit", scope: "ou", chat_type: "" },
    { openbee: 2, m: "m1", b: "b1", a: "submit", chat_type: "" },
  ]) {
    assert.equal(parseUIAction(bad), undefined, JSON.stringify(bad));
  }
});

test("formValues turns Feishu form values into text", () => {
  assert.deepEqual(formValues({ a: "x", b: true, c: false, d: ["1", "2"], e: 3, f: null }), { a: "x", b: "true", c: "false", d: "1,2", e: "3" });
  assert.deepEqual(formValues(undefined), {});
});

test("uiErrorText explains rejected actions", () => {
  assert.equal(uiErrorText("zh", -32005, ""), "这个表单已经提交过了");
  assert.equal(uiErrorText("en", -32602, "City is required"), "Not sent: City is required");
  assert.equal(uiErrorText("en", -32004, ""), "This message is no longer available");
  assert.equal(uiErrorText("zh", undefined, "boom"), "操作失败，请稍后再试");
  assert.equal(uiErrorText("zh", -32602, "「预算」超出范围（100 – 5000）"), "提交失败：「预算」超出范围（100 – 5000）");
});

async function fakeFeishu(t) {
  const fake = await startFakeFeishu();
  t.after(() => fake.close());
  return fake;
}

const groupRaw = JSON.stringify({ event: { message: { message_id: "om_1", chat_id: "oc_group", chat_type: "group" } } });
const sentUI = { message_id: "m1", parts: [{ text: "Plan" }, { block: checklist, text: "x" }, { block: form, text: "x" }] };

function withState(state) {
  return { message_id: "m1", parts: sentUI.parts.map((p) => (p.block && state[p.block.id] ? { ...p, state: state[p.block.id] } : p)) };
}

async function sendUICard(t, uiAction, { buttons } = {}) {
  const fake = await fakeFeishu(t);
  const env = await startChannel(t, fake, { uiAction });
  const res = await env.channel.send(
    sendRequest({ reply_to: { message_id: "om_1", raw: groupRaw }, content: "Plan\n- [ ] Passport", ui: sentUI, buttons }),
    env.ctx,
    new AbortController().signal,
  );
  return { fake, ...env, cardId: res.platform_message_id };
}

function sentCard(fake) {
  const reply = fake.of("reply").find((c) => c.body.msg_type === "interactive");
  return JSON.parse(reply.body.content);
}

function checkerValue(card, index) {
  return card.body.elements.filter((e) => e.tag === "checker")[index].behaviors[0].value;
}

function submitValue(card) {
  return card.body.elements.find((e) => e.tag === "form").elements.find((e) => e.form_action_type === "submit").behaviors[0].value;
}

test("messages with components are sent as one interactive card", async (t) => {
  const { fake, cardId } = await sendUICard(t);
  assert.match(cardId, /^om_sent_/);
  assert.equal(fake.of("reply").length, 1);
  const card = sentCard(fake);
  assert.deepEqual(card.body.elements[0], { tag: "markdown", content: "Plan" });
  assert.ok(tags(card).includes("checker"));
  assert.ok(tags(card).includes("form"));
});

test("ticking an item reports it and redraws the card from the reply", async (t) => {
  const reply = withState({ b1: { checked: [true, true] } });
  const { fake, connector, uiCalls, cardId } = await sendUICard(t, async () => reply);
  const card = sentCard(fake);
  const result = await connector.deliver(cardActionEvent({ messageId: cardId, value: checkerValue(card, 0), action: { tag: "checker", checked: true } }));
  assert.equal(uiCalls.length, 1);
  const call = uiCalls[0];
  assert.deepEqual(
    { message_id: call.message_id, block_id: call.block_id, action: call.action, item: call.item, checked: call.checked },
    { message_id: "m1", block_id: "b1", action: "check", item: 0, checked: true },
  );
  assert.deepEqual(
    { chat_id: call.inbound.chat_id, sender_id: call.inbound.sender_id, session_scope: call.inbound.session_scope, message_id: call.inbound.message_id },
    { chat_id: "oc_group", sender_id: "ou_user", session_scope: "ou_user", message_id: `${cardId}#b1` },
  );
  assert.equal(result.card.type, "raw");
  assert.deepEqual(
    result.card.data.body.elements.filter((e) => e.tag === "checker").map((c) => c.checked),
    [true, true],
  );
  assert.equal(fake.of("reaction_add").length, 0);
});

test("submitting the form sends its values and shows them read-only", async (t) => {
  const values = { city: "Paris", nights: "2", wide: "", budget: "300", room: "Twin", breakfast: "true" };
  const { fake, connector, uiCalls, cardId } = await sendUICard(t, async () => withState({ b2: { values } }));
  const card = sentCard(fake);
  const result = await connector.deliver(
    cardActionEvent({ messageId: cardId, value: submitValue(card), action: { form_value: { city: "Paris", nights: "2", budget: "300", room: "Twin", breakfast: true } } }),
  );
  assert.equal(uiCalls[0].action, "submit");
  assert.deepEqual(uiCalls[0].values, { city: "Paris", nights: "2", budget: "300", room: "Twin", breakfast: "true" });
  assert.match(uiCalls[0].inbound.raw, /"chat_type":"group"/);
  assert.ok(!tags(result.card.data).includes("form"));
  assert.match(JSON.stringify(result.card.data), /- City: Paris/);
  await waitUntil(() => fake.of("reaction_add").length === 1);
});

test("only the session owner can act on components", async (t) => {
  const { fake, connector, uiCalls, cardId } = await sendUICard(t, async () => sentUI);
  const result = await connector.deliver(
    cardActionEvent({ messageId: cardId, operator: { open_id: "ou_other", union_id: "on_other" }, value: checkerValue(sentCard(fake), 1), action: { checked: true } }),
  );
  assert.equal(result.toast.type, "warning");
  assert.equal(uiCalls.length, 0);
});

test("rejected actions answer with a toast that names the field", async (t) => {
  const { RpcError } = await import("@theopenbee/channel-sdk");
  let error = new RpcError(-32602, "Budget is out of range (100 – 500)");
  const { fake, connector, cardId } = await sendUICard(t, async () => {
    throw error;
  });
  const card = sentCard(fake);
  const value = submitValue(card);
  let result = await connector.deliver(cardActionEvent({ messageId: cardId, value, action: { form_value: { city: "Paris", budget: "9" } } }));
  assert.deepEqual(result, { toast: { type: "error", content: "Not sent: Budget is out of range (100 – 500)" } });
  error = new RpcError(-32005, "form already submitted");
  result = await connector.deliver(cardActionEvent({ messageId: cardId, value, action: { form_value: { city: "Paris" } } }));
  assert.deepEqual(result, { toast: { type: "info", content: "This form was already submitted" } });
  assert.equal(fake.of("reaction_add").length, 0);
});

test("option buttons on a component card keep the components once answered", async (t) => {
  const { fake, connector, dispatched, cardId } = await sendUICard(t, undefined, { buttons: [{ label: "Done", text: "done" }] });
  const card = sentCard(fake);
  const buttonsRow = card.body.elements.at(-1);
  const value = buttonsRow.columns[0].elements[0].behaviors[0].value;
  const result = await connector.deliver(cardActionEvent({ messageId: cardId, value }));
  assert.equal(dispatched.at(-1).text, "done");
  const elements = result.card.data.body.elements;
  assert.ok(elements.some((e) => e.tag === "form"));
  assert.equal(elements.at(-1).text.content, "Selected: Done");
});

test("components that do not fit fall back to text", async (t) => {
  const fake = await fakeFeishu(t);
  const env = await startChannel(t, fake);
  const big = { type: "cards", cards: Array.from({ length: 12 }, (_, i) => ({ title: `T${i}`, body: "x".repeat(2000) })) };
  await env.channel.send(
    sendRequest({ reply_to: { raw: groupRaw }, content: "fallback text", ui: { message_id: "m1", parts: [{ block: big, text: "x" }, { block: big, text: "x" }] } }),
    env.ctx,
    new AbortController().signal,
  );
  assert.equal(fake.of("reply")[0].body.msg_type, "post");
  assert.ok(env.logs.some((l) => l.message === "components do not fit in one card, sending text"));
});
