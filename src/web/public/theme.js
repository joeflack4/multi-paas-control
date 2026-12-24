// Runs before the first paint, so a chosen theme doesn't flash. Not inline: the content policy forbids it.
try {
  const theme = localStorage.getItem('theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
} catch {}
