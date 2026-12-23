# Hedged Team Sync — setup (ek baar)

Karan ka sirf ek step: Cloudflare connect link par tap karke free account se login/signup.
Uske baad Muse ye karega:
1. KV namespace `hedged-sync` banana
2. Worker `hedged-sync` deploy karna (`worker.js`), KV binding `HEDGED_KV`
3. Secret `PW_HASH` set karna = gate password ka SHA-256 (page wala hash; password kisi ko batana nahi padta)
4. `index.html` me `SYNC_URL` me worker URL daal kar push karna
5. Do browser context me live test: ek me Interested, dusre me dikhe

## Kya-kya sync hota hai
- Har lead ka status (Interested / Call back / No answer / Not interested) — Permanent, Daily, High Value teeno sections me same
- Har lead ka note (card ke neeche 📝 box)
- Pitch message
- Digital Card: fields, design, template, logo

Filters/search har phone ke apne rehte hain (warna ek dusre ki screen hilti rahegi).

## Security
- Page me koi token/API key nahi hai. Har request me team password jata hai,
  server SHA-256 match karta hai; galat password par 401 + delay.
- Password phone ke localStorage me rehta hai (unlock yaad rakhne jaisa hi);
  Lock dabane par hat jata hai. Team ke apne phones ke liye theek hai.
- Data Cloudflare KV me hai, sirf sahi password wala padh/likh sakta hai.
- Free tier: Workers 100k request/day, KV 100k read/day — team ke liye kaafi se zyada.

## Data kahan hai, kaise dekhe (Karan ke liye)
Sab kuch Cloudflare dashboard (dash.cloudflare.com) me saaf naam se milega:
- **Worker:** Workers & Pages → `hedged-sync` (yehi sync ka server hai)
- **Data storage:** Workers & Pages → KV → `hedged-sync` namespace → andar ek hi key `hedged-state-v1`
  (usi me saare leads ka status, notes, pitch message aur Digital Card save hota hai)
- Data dekhna ho to KV namespace kholo, key `hedged-state-v1` par click karo — JSON dikhega.
  Wahan kuch edit/delete mat karna, warna team ka sync data ud jayega.
- Secret `PW_HASH` Worker ki Settings → Variables me hai (sirf password ka hash, asli password kahin nahi).
