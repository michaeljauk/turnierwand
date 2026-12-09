// Types of overview.js for the tests. The DOM type of the result comes from the caller.

type Navigation = { goTo: (...args: never[]) => unknown };

type ReadinessPage = { signIns?: number | null; origin: string };

export function renderOverview(
  snap: unknown,
  nav: Navigation,
  now: string | null,
  page?: ReadinessPage,
): unknown;
export function overviewBack(step: string, nav: Navigation): unknown;
