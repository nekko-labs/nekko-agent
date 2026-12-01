# slugify(text)

Turn a title into a URL slug.

1. Lowercase the text.
2. Replace `&` with the word `and`.
3. Remove accents from letters (`é` -> `e`, `ü` -> `u`).
4. Every run of characters that is not `a-z` or `0-9` becomes a single `-`.
5. No leading or trailing `-`.
6. If the result is longer than 50 characters, cut it to 50 and then remove any trailing `-`.
7. An input with no letters or digits returns an empty string.
