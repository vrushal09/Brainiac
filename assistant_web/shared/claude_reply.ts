// What Claude actually answered in one turn. No imports, so the tests can load it directly.
//
// The CLI's final "result" field is not always Claude's last message: newer versions can fill it with the output of a
// background summary step (seen as "post_turn_summary" / "task_summary" events) instead. So the answer is taken from
// the assistant messages themselves, the last one that has text, and "result" is only used when there is none.

type block = { type?: string; text?: string };
export type stream_event = { type?: string; subtype?: string; message?: { id?: string; content?: block[] }; result?: string };

export class reply_tracker {
  private order: string[] = [];
  private texts = new Map<string, string[]>();
  private anonymous = 0;

  // Feed every stream event of the turn. Text blocks of one message can arrive in several events; they are joined.
  add(event: stream_event): void {
    if (event.type !== "assistant") return;
    const parts = (event.message?.content ?? []).filter((part) => part.type === "text" && part.text?.trim()).map((part) => part.text as string);
    if (!parts.length) return;
    const id = event.message?.id || `anonymous-${this.anonymous++}`;
    if (!this.texts.has(id)) {
      this.texts.set(id, []);
      this.order.push(id);
    } else {
      // A message that gets more text moves to the end, as it is the newest
      this.order = [...this.order.filter((known) => known !== id), id];
    }
    this.texts.get(id)!.push(...parts);
  }

  // The answer of the turn: the last assistant message with text, else what the CLI put in "result".
  answer(result_field: string | undefined): string {
    const last = this.order[this.order.length - 1];
    const text = last ? this.texts.get(last)!.join("\n").trim() : "";
    return text || (result_field ?? "").trim();
  }

  reset(): void {
    this.order = [];
    this.texts.clear();
  }
}
