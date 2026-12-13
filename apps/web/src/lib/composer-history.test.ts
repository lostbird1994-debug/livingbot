import { describe, expect, it } from "vitest";

import type { ComposerSnapshot } from "./composer-history.js";
import { ComposerHistory, caretBefore, editKind, editPrefixLength } from "./composer-history.js";

const at = (text: string, caret = text.length): ComposerSnapshot => ({
  text,
  bindings: [],
  caret,
});

/** Applies `next` on top of `previous` as the composer would record it. */
function type(
  history: ComposerHistory,
  previous: string,
  next: string,
  now: number,
  kind = editKind(previous, next),
) {
  history.record(at(previous, caretBefore(previous, next)), kind, now);
  return at(next);
}

describe("composer history", () => {
  it("restores a whole run of deleted characters with one undo", () => {
    const history = new ComposerHistory();
    let state = at("");
    let now = 1_000;
    for (const text of ["h", "he", "hel", "hell", "hello"]) {
      state = type(history, state.text, text, now);
      now += 60;
    }
    // Held backspace over "llo": one step, so one undo brings all three back.
    for (const text of ["hell", "hel", "he"]) {
      state = type(history, state.text, text, now);
      now += 60;
    }
    expect(state.text).toBe("he");
    state = history.undo(state) ?? state;
    expect(state.text).toBe("hello");
    expect(state.caret).toBe(5);
    // The typing that came before it is a single earlier step.
    state = history.undo(state) ?? state;
    expect(state.text).toBe("");
  });

  it("keeps a pause between two runs as two steps", () => {
    const history = new ComposerHistory();
    let state = type(history, "", "a", 1_000);
    state = type(history, "a", "ab", 1_200);
    // A think longer than the merge window, then more typing: its own step.
    state = type(history, "ab", "abc", 5_000);
    state = history.undo(state) ?? state;
    expect(state.text).toBe("ab");
    state = history.undo(state) ?? state;
    expect(state.text).toBe("");
  });

  it("answers a paste with its own step instead of merging it into typing", () => {
    const history = new ComposerHistory();
    let state = type(history, "", "line", 1_000);
    state = type(history, "line", "line pasted words", 1_010, "replace");
    state = history.undo(state) ?? state;
    expect(state.text).toBe("line");
    // The next typed characters open a fresh step rather than reopening the paste.
    state = type(history, "line", "line!", 1_020);
    state = history.undo(state) ?? state;
    expect(state.text).toBe("line");
  });

  it("redo walks forward again over the same steps", () => {
    const history = new ComposerHistory();
    let state = type(history, "", "hi", 1_000);
    state = history.undo(state) ?? state;
    expect(state.text).toBe("");
    state = history.redo(state) ?? state;
    expect(state.text).toBe("hi");
  });

  it("drops the redo trail once a new edit lands", () => {
    const history = new ComposerHistory();
    let state = type(history, "", "hi", 1_000);
    state = history.undo(state) ?? state;
    state = type(history, "", "bye", 2_000);
    expect(history.redo(state)).toBeNull();
  });

  it("has nothing to undo on a draft nobody edited", () => {
    const history = new ComposerHistory();
    expect(history.undo(at("saved draft"))).toBeNull();
    expect(history.redo(at("saved draft"))).toBeNull();
  });

  it("forgets an older draft when the composer moves to another one", () => {
    const history = new ComposerHistory();
    let state = type(history, "", "mine", 1_000);
    history.reset();
    state = type(history, "", "theirs", 2_000);
    expect(history.undo(state)?.text).toBe("");
    expect(history.undo(at(""))).toBeNull();
  });
});

describe("composer edit location", () => {
  it("finds where the two texts part", () => {
    expect(editPrefixLength("hello", "hello there")).toBe(5);
    expect(editPrefixLength("hello", "helo")).toBe(3);
    expect(editPrefixLength("", "abc")).toBe(0);
  });

  it("puts the caret after the words a deletion removed", () => {
    expect(caretBefore("hello", "he")).toBe(5);
    expect(caretBefore("one\ntwo", "one\n")).toBe(7);
    // An insertion leaves the caret where it started typing.
    expect(caretBefore("he", "hello")).toBe(2);
  });

  it("names the kind of change so runs merge only with their own", () => {
    expect(editKind("he", "hello")).toBe("insert");
    expect(editKind("hello", "he")).toBe("delete");
    expect(editKind("hi", "ho")).toBe("replace");
  });
});
