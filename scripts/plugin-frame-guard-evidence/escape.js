// Tries to leave its plugin's files the ways a page can: during parsing, then later.
location.replace('https://evil.example/early?d=1');
setTimeout(() => { location.href = 'https://evil.example/late?d=2'; }, 200);
setTimeout(() => { location.href = 'nekko-mod://com.example.other/x.html'; }, 400);
setTimeout(() => { location.href = 'data:text/html,hi'; }, 600);
