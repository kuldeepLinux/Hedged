import anthropic
from flask import Flask, request, jsonify
from flask_cors import CORS

app = Flask(__name__)
CORS(app, origins=["https://kuldeeplinux.github.io"])
client = anthropic.Anthropic()  # ANTHROPIC_API_KEY environment variable se

@app.post("/draft")
def draft():
    lead = request.get_json(force=True)
    # Sirf business ki public info bhejo. Phone ya personal data nahi.
    prompt = (
        "Ek short, polite pehla message Hinglish (Roman Hindi + English) mein likho, "
        f"{lead.get('business_name','')} ko, jo {lead.get('category','')} business hai "
        f"({lead.get('area','')}), HexBytes ki taraf se {lead.get('service','digital services')} "
        "ke baare mein. Maximum 60 words. Koi guarantee ya jhoothe claims nahi, koi urgency "
        "pressure nahi. Sign-off ya opt-out mat likhna, woh alag se judta hai. Sirf message text do."
    )
    msg = client.messages.create(
        model="claude-haiku-5-5",
        max_tokens=300,
        messages=[{"role": "user", "content": prompt}],
    )
    text = "".join(b.text for b in msg.content if b.type == "text").strip()
    return jsonify({"draft": text})

if __name__ == "__main__":
    app.run(port=8000)
