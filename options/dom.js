// options/dom.js — small DOM helpers shared by the option groups.

const $ = (id) => document.getElementById(id);

function fillSelect(select, items, value) {
  select.replaceChildren(...items.map(({ id, label }) => new Option(label, id)));
  if (items.some((item) => String(item.id) === String(value))) select.value = String(value);
}

function svgNode(name, attrs) {
  const node = document.createElementNS("http://www.w3.org/2000/svg", name);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  return node;
}
