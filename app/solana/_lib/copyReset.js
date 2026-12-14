export function scheduleCopyReset(activeId, clear, schedule, delay, reset) {
  if (activeId) clear(activeId);
  return schedule(reset, delay);
}

export function clearScheduledCopy(activeId, clear) {
  if (activeId) clear(activeId);
  return 0;
}
