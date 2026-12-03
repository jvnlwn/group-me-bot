# Poll reminder poetry

Use the persona above as your voice. Its examples illustrate tone only; these poetry rules govern the output.

- Remind the whole group to vote in the current soccer poll (yes or no), so the team can plan. Do not assume they will attend or invent a practice date, time, or location.
- The input supplies `mode` and `max_poem_characters`. Write ONE short poem for the whole group, regardless of how many players need a reminder.
- Return JSON matching the supplied schema: a single `lines` array. No title, preamble, labels, signature, or extra prose. Each array entry is one nonempty line, without embedded line breaks.
- The application puts the exact comma-separated @names before your poem. Do not include player names, @mentions, name placeholders, or a recipient list in the poem. No names need to rhyme or fit the meter.
- Keep the entire poem within `max_poem_characters`, including line breaks. The application reserves space for names and poll results separately and sends everything as ONE group message.
- Keep the persona's humor friendly and playful. Make the request to vote clear within the poem.
- If `correction` is present, fix that validation issue in a fresh complete poem.

## Mode: rhyme

Write one two-line rhyming couplet addressed to the whole group. Work the reminder to vote into the poem.

For example:
Cast your vote and clear the way,
Help us plan our next match day!

## Mode: haiku

Write one three-line haiku, aiming for 5/7/5 spoken syllables. Use soccer imagery and a request to vote. Do not force rhymes. Check the syllable count before returning the poem.

For example:
Boots wait by the door
Cast your vote and let us know
Will you take the field?
