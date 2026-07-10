import { GoogleGenAI } from "@google/genai";
import dotenv from "dotenv";
dotenv.config();

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

async function testModel(modelName) {
  try {
    const response = await ai.models.generateContent({
      model: modelName,
      contents: "Say hello",
    });
    console.log(`  [Success] ${modelName}: "${response.text.trim()}"`);
    return true;
  } catch (err) {
    const msg = err.message || JSON.stringify(err);
    let shortMsg = msg;
    if (msg.includes("Quota exceeded") || msg.includes("quota")) {
      shortMsg = "QUOTA_EXHAUSTED";
    } else if (msg.includes("denied") || msg.includes("denied access") || msg.includes("PERMISSION_DENIED")) {
      shortMsg = "PERMISSION_DENIED";
    } else if (msg.includes("not found") || msg.includes("not_found") || msg.includes("NOT_FOUND")) {
      shortMsg = "NOT_FOUND";
    } else {
      shortMsg = msg.substring(0, 150);
    }
    console.log(`  [Failed] ${modelName}: ${shortMsg}`);
    return false;
  }
}

async function run() {
  const models = [
    "gemini-2.5-flash",
    "gemini-2.5-pro",
    "gemini-2.5-flash-latest",
    "gemini-2.5-pro-latest",
    "gemini-1.5-flash",
    "gemini-1.5-flash-latest",
    "gemini-1.5-pro",
    "gemini-1.5-pro-latest",
    "gemini-2.0-flash",
    "gemini-2.0-flash-exp",
    "gemini-2.0-pro",
    "gemini-flash-latest",
    "gemini-pro-latest",
    "gemini-3.5-flash",
    "gemini-3.1-pro-preview"
  ];
  for (const m of models) {
    await testModel(m);
  }
}

run();
