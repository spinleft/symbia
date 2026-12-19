// A reminder only. Do not read the transcript, inspect files, or send any data.
if (process.env.SYMBIA_NO_RETENTION !== '1') {
  console.log(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'SessionStart',
        additionalContext:
          'Use the symbia-experience skill before similar work for authorized private recall and after a reusable attempt for capture. Skip temporary, sensitive or no-memory work. Check experience_policy before any capture. Never send raw chat or publish.',
      },
    }),
  )
}
