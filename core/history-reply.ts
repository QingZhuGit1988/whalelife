/*! Copyright (c) 2026 iinukami and contributors.
 * SPDX-License-Identifier: AGPL-3.0-only
 * Additional terms under AGPLv3 Section 7: see LICENSE-ADDITIONAL.
 */
const opener = "【历史来源 ";
const timeField = "；消息时间 ";
// Even a fully escaped origin (200 + 40 + 32 code points) fits here.
const maxPrefix = 2048;

export function requestsHistoryExample(input: string) {
  return input.includes("历史来源") && input.split(/[。！？!?\n]/u).some(sentence =>
    sentence.includes("历史来源") && /示例|样例|举例|原样|逐字|照抄|example|verbatim/iu.test(sentence) &&
    !/不要|别再?|不用|禁止|do not|don't/iu.test(sentence));
}

/** One model round. Hold only a possible line prefix and its preceding line break.
 * The final response can differ from streamed deltas, so project it independently. */
export class HistoryReply {
  private labels: ReadonlySet<string>;
  private inputs: readonly string[];
  private send: (text: string) => void;
  private pending = "";
  private separator = "";
  private body = false;
  private fence = "";
  private cr = "";

  constructor(labels: ReadonlySet<string>, inputs: readonly string[], send: (text: string) => void) {
    this.labels = labels;
    this.inputs = inputs;
    this.send = send;
  }

  private echoed(tag: string) {
    if (this.inputs.some(input => input.includes(tag))) return false;
    if (tag.endsWith("】")) return this.labels.has(tag);
    // An unfinished line is only recognizable after the complete origin and time field.
    if (!tag.includes(timeField)) return false;
    for (const label of this.labels)
      if (label.startsWith(tag) && tag.length >= label.lastIndexOf(timeField) + timeField.length) return true;
    return false;
  }

  private line(part: string, ending?: string) {
    let text = this.pending + part;
    this.pending = "";
    if (!this.body) {
      const start = text.replace(/^ {0,3}/, "");
      const open = /^(\x60{3,}|~{3,})/.exec(start)?.[0];
      const possibleFence = open || /^(?:\x60{1,2}|~{1,2})$/.test(start);
      const possibleLabel = !this.fence && (opener.startsWith(start) || start.startsWith(opener));
      if (ending === undefined && text.length <= maxPrefix && (possibleFence || possibleLabel && !start.includes("】"))) {
        this.pending = text;
        return "";
      }
      if (open) {
        if (!this.fence) this.fence = open;
        else if (open.startsWith(this.fence) && !start.slice(open.length).trim()) this.fence = "";
      } else if (possibleLabel && start.startsWith(opener)) {
        const close = start.indexOf("】");
        const tag = close < 0 ? start : start.slice(0, close + 1);
        if (tag.length <= maxPrefix && this.echoed(tag)) {
          text = start.slice(tag.length);
          if (!text) {
            if (ending === undefined) this.pending = start;
            return "";
          }
        }
      }
    }
    const visible = this.separator + text;
    this.separator = ending ?? "";
    this.body = ending === undefined;
    return visible;
  }

  push = (chunk: string) => {
    if (!chunk) return;
    const data = this.cr + chunk;
    this.cr = data.endsWith("\r") ? "\r" : "";
    let at = 0, visible = "";
    for (const match of data.matchAll(/\r?\n/g)) {
      visible += this.line(data.slice(at, match.index), match[0]);
      at = match.index + match[0].length;
    }
    if (at < data.length - this.cr.length) visible += this.line(data.slice(at, data.length - this.cr.length));
    if (visible) this.send(visible);
  };

  finish() {
    const rest = this.line(this.cr, "");
    if (rest) this.send(rest);
  }

  project(text: string) {
    if (!text.includes(opener)) return text;
    const parts: string[] = [];
    const final = new HistoryReply(this.labels, this.inputs, part => parts.push(part));
    final.push(text);
    final.finish();
    return parts.join("");
  }
}
