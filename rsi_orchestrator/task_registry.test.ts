import {getRegisteredTask, listRegisteredTasks, TASK_REGISTRY} from "./task_registry";

describe("task_registry", () => {
  test("registers English and modern Hebrew Rashi/Tosafot translation tasks", () => {
    const taskTypes = listRegisteredTasks().map(task => task.taskType);
    expect(taskTypes).toContain("rashi_tosafot_translation");
    expect(taskTypes).toContain("rashi_tosafot_modern_hebrew");
    expect(getRegisteredTask("rashi_tosafot_translation")?.taskType)
      .toBe("rashi_tosafot_translation");
    expect(getRegisteredTask("rashi_tosafot_modern_hebrew")?.taskType)
      .toBe("rashi_tosafot_modern_hebrew");
    expect(getRegisteredTask("nonexistent_task")).toBeUndefined();
  });

  test("every registered task declares non-empty metadata and managed output paths", () => {
    for (const [taskType, task] of Object.entries(TASK_REGISTRY)) {
      expect(task.taskType).toBe(taskType);
      expect(task.description.trim().length).toBeGreaterThan(0);
      expect(task.promptVersion.trim().length).toBeGreaterThan(0);
      expect(task.managedOutputPaths.length).toBeGreaterThan(0);
    }
  });
});
