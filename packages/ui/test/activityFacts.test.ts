import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getActivitySnapshot,
  publishActivity,
  resetActivityFacts,
  subscribeActivity,
} from "../src/session/activityFacts";

const CHAT = "conversation.general";
const ANSWER = "answer.screenshot";
const INTERVIEW = "interview.rehearsal";

function idle() {
  return { pending: false, thinking: false, working: false, replying: false, waiting: false };
}

describe("activity facts", () => {
  afterEach(resetActivityFacts);

  it("publishes per actor and removes the fact when it is withdrawn", () => {
    publishActivity(CHAT, { ...idle(), thinking: true });
    publishActivity(ANSWER, { ...idle(), error: "失败" });

    const snapshot = getActivitySnapshot();
    expect(snapshot[CHAT]).toMatchObject({ thinking: true });
    expect(snapshot[ANSWER]).toMatchObject({ error: "失败" });

    publishActivity(CHAT, undefined);
    expect(getActivitySnapshot()[CHAT]).toBeUndefined();
    expect(Object.keys(getActivitySnapshot())).toEqual([ANSWER]);
  });

  it("keeps the snapshot reference stable when nothing changes", () => {
    publishActivity(CHAT, idle());
    const first = getActivitySnapshot();
    publishActivity(CHAT, idle());
    expect(getActivitySnapshot()).toBe(first);
  });

  it("does not notify subscribers for an unchanged fact", () => {
    const listener = vi.fn();
    subscribeActivity(listener);
    publishActivity(CHAT, idle());
    publishActivity(CHAT, idle());
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("notifies subscribers and hands out frozen entries", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeActivity(listener);
    publishActivity(INTERVIEW, { ...idle(), listening: true });

    expect(listener).toHaveBeenCalledTimes(1);
    const activity = getActivitySnapshot()[INTERVIEW];
    expect(activity).toMatchObject({ listening: true });
    expect(Object.isFrozen(activity)).toBe(true);
    expect(Object.isFrozen(getActivitySnapshot())).toBe(true);

    unsubscribe();
    publishActivity(INTERVIEW, undefined);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("returns an empty snapshot after reset", () => {
    publishActivity(CHAT, idle());
    resetActivityFacts();
    expect(getActivitySnapshot()).toEqual({});
  });
});
