import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ACTIVITY_ACTORS,
  getActivitySnapshot,
  publishActivity,
  resetActivityFacts,
  subscribeActivity,
} from "../src/session/activityFacts";

function idle() {
  return { pending: false, thinking: false, working: false, replying: false, waiting: false };
}

describe("activity facts", () => {
  afterEach(resetActivityFacts);

  it("publishes per actor and removes the fact when it is withdrawn", () => {
    publishActivity(ACTIVITY_ACTORS.chat, { ...idle(), thinking: true });
    publishActivity(ACTIVITY_ACTORS.answer, { ...idle(), error: "失败" });

    const snapshot = getActivitySnapshot();
    expect(snapshot[ACTIVITY_ACTORS.chat]).toMatchObject({ thinking: true });
    expect(snapshot[ACTIVITY_ACTORS.answer]).toMatchObject({ error: "失败" });

    publishActivity(ACTIVITY_ACTORS.chat, undefined);
    expect(getActivitySnapshot()[ACTIVITY_ACTORS.chat]).toBeUndefined();
    expect(Object.keys(getActivitySnapshot())).toEqual([ACTIVITY_ACTORS.answer]);
  });

  it("keeps the snapshot reference stable when nothing changes", () => {
    publishActivity(ACTIVITY_ACTORS.chat, idle());
    const first = getActivitySnapshot();
    publishActivity(ACTIVITY_ACTORS.chat, idle());
    expect(getActivitySnapshot()).toBe(first);
  });

  it("does not notify subscribers for an unchanged fact", () => {
    const listener = vi.fn();
    subscribeActivity(listener);
    publishActivity(ACTIVITY_ACTORS.chat, idle());
    publishActivity(ACTIVITY_ACTORS.chat, idle());
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("notifies subscribers and hands out frozen entries", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeActivity(listener);
    publishActivity(ACTIVITY_ACTORS.interview, { ...idle(), listening: true });

    expect(listener).toHaveBeenCalledTimes(1);
    const activity = getActivitySnapshot()[ACTIVITY_ACTORS.interview];
    expect(activity).toMatchObject({ listening: true });
    expect(Object.isFrozen(activity)).toBe(true);
    expect(Object.isFrozen(getActivitySnapshot())).toBe(true);

    unsubscribe();
    publishActivity(ACTIVITY_ACTORS.interview, undefined);
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("returns an empty snapshot after reset", () => {
    publishActivity(ACTIVITY_ACTORS.chat, idle());
    resetActivityFacts();
    expect(getActivitySnapshot()).toEqual({});
  });
});
