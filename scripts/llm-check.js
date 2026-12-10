'use strict';
// Checks the Gemini fallback end to end. Run in YOUR terminal (keeps the key out of logs/chat):
//   GEMINI_API_KEY=... node scripts/llm-check.js          (bash)
//   $env:GEMINI_API_KEY="..."; node scripts/llm-check.js  (PowerShell)
const { llmCompile, enabled, MODEL } = require('../src/compiler/llm');
const { parseRule } = require('../src/compiler/parser');
const texts = [
  'If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest.',
  "If the customer's risk score is more than 70, decline it as an account takeover and keep checking the rest.",
  'Two things together make this a hold for the analysts as mule activity: the account made 3 or more MFS cash-outs in the 10 minutes before this one, and the account was opened 60 days ago or less. Keep checking the rest.',
];
(async () => {
  if (!enabled()) { console.log('GEMINI_API_KEY is not set'); return; }
  for (const t of texts) {
    const t0 = Date.now();
    const r = await llmCompile(t);
    console.log(`\n${t}\n  gemini (${MODEL}, ${Date.now() - t0} ms): ${JSON.stringify(r)}\n  parser: ${JSON.stringify(parseRule(t).when)}`);
  }
})();
