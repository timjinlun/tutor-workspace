import { beforeEach, expect, it } from "vitest";
import { useStore } from "../src/store";
import { emptyState } from "../src/core/types";
import { todayISO } from "../src/core/date";

beforeEach(() => useStore.setState({ s: emptyState(), jarFeedback: { seq: 0, changes: [] } }));

it("新加的固定课默认从今天起生效，也可以指定起始日", () => {
  useStore.getState().addTemplate({ studentId: "s1", courseId: "c1", weekday: 6, time: "10:00" });
  useStore.getState().addTemplate({ studentId: "s1", courseId: "c1", weekday: 0, time: "10:00", startDate: "2026-12-05" });
  expect(useStore.getState().s.templates.map((t) => t.startDate)).toEqual([todayISO(), "2026-12-05"]);
});
