"use strict";
var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// test/labels.test.ts
var import_strict = __toESM(require("node:assert/strict"));
var import_node_fs2 = require("node:fs");
var import_node_os = require("node:os");
var import_node_path2 = __toESM(require("node:path"));

// src/handlers/labels.ts
var import_node_fs = require("node:fs");
var import_node_path = __toESM(require("node:path"));
var MAX_LABEL_CHARS = 32;
function labelsPath(dataDir) {
  return import_node_path.default.join(dataDir, "labels.json");
}
function labelKey(scope, dir2, fileName) {
  return `${scope}/${scope === "project" ? dir2 : ""}/${fileName}`;
}
function readLabels(dataDir) {
  const file = labelsPath(dataDir);
  if (!(0, import_node_fs.existsSync)(file)) return {};
  try {
    const parsed = JSON.parse((0, import_node_fs.readFileSync)(file, "utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const result = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.trim()) result[key] = value.trim();
    }
    return result;
  } catch {
    return {};
  }
}
function writeLabels(dataDir, map) {
  const file = labelsPath(dataDir);
  if (!(0, import_node_fs.existsSync)(dataDir)) (0, import_node_fs.mkdirSync)(dataDir, { recursive: true });
  const tmp = `${file}.tmp`;
  try {
    (0, import_node_fs.writeFileSync)(tmp, JSON.stringify(map, null, 2) + "\n", { encoding: "utf8", mode: 384 });
    (0, import_node_fs.renameSync)(tmp, file);
  } catch (error) {
    (0, import_node_fs.rmSync)(tmp, { force: true });
    throw error;
  }
}
function setLabel(dataDir, key, label) {
  const map = readLabels(dataDir);
  const trimmed = label.trim().slice(0, MAX_LABEL_CHARS);
  if (trimmed) map[key] = trimmed;
  else delete map[key];
  writeLabels(dataDir, map);
  return { label: trimmed, map };
}
function renameLabel(dataDir, fromKey, toKey) {
  const map = readLabels(dataDir);
  if (!(fromKey in map)) return;
  map[toKey] = map[fromKey];
  delete map[fromKey];
  writeLabels(dataDir, map);
}
function dropLabel(dataDir, key) {
  const map = readLabels(dataDir);
  if (!(key in map)) return;
  delete map[key];
  writeLabels(dataDir, map);
}
function labelOf(map, key) {
  return map[key] ?? "";
}

// test/labels.test.ts
var dir = (0, import_node_fs2.mkdtempSync)(import_node_path2.default.join((0, import_node_os.tmpdir)(), "label-"));
try {
  import_strict.default.deepEqual(readLabels(dir), {});
  const k = labelKey("project", "default-8c14e7ae", "aicode-new-build.md");
  import_strict.default.equal(k, "project/default-8c14e7ae/aicode-new-build.md");
  import_strict.default.equal(labelKey("global", "ignored", "g.md"), "global//g.md", "\u5168\u5C40\u4E0D\u5E26\u76EE\u5F55\u6BB5");
  const r = setLabel(dir, k, "aicode-new");
  import_strict.default.equal(r.label, "aicode-new");
  import_strict.default.ok((0, import_node_fs2.existsSync)(import_node_path2.default.join(dir, "labels.json")));
  import_strict.default.equal(readLabels(dir)[k], "aicode-new");
  setLabel(dir, k, "  spaced  ");
  import_strict.default.equal(readLabels(dir)[k], "spaced");
  setLabel(dir, k, "x".repeat(80));
  import_strict.default.equal(readLabels(dir)[k].length, MAX_LABEL_CHARS);
  setLabel(dir, k, "");
  import_strict.default.equal(k in readLabels(dir), false);
  setLabel(dir, k, "keep-me");
  const k2 = labelKey("project", "default-8c14e7ae", "renamed.md");
  renameLabel(dir, k, k2);
  const map = readLabels(dir);
  import_strict.default.equal(k in map, false, "\u65E7\u952E\u5E94\u88AB\u79FB\u9664");
  import_strict.default.equal(map[k2], "keep-me", "\u65B0\u952E\u5E94\u4FDD\u7559\u6807\u7B7E");
  dropLabel(dir, k2);
  import_strict.default.deepEqual(readLabels(dir), {});
  setLabel(dir, labelKey("project", "a-11111111", "x.md"), "proj-a");
  setLabel(dir, labelKey("project", "b-22222222", "x.md"), "proj-b");
  const two = readLabels(dir);
  import_strict.default.equal(two[labelKey("project", "a-11111111", "x.md")], "proj-a");
  import_strict.default.equal(two[labelKey("project", "b-22222222", "x.md")], "proj-b");
  import_strict.default.equal(labelOf(two, labelKey("project", "c-33333333", "y.md")), "");
  (0, import_node_fs2.writeFileSync)(import_node_path2.default.join(dir, "labels.json"), "not json");
  import_strict.default.deepEqual(readLabels(dir), {});
} finally {
  (0, import_node_fs2.rmSync)(dir, { recursive: true, force: true });
}
console.log("labels \u6D4B\u8BD5\u901A\u8FC7");
