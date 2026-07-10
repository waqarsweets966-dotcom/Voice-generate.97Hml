import express from "express";
import path from "path";
import { fileURLToPath } from "url";
import { createServer as createViteServer } from "vite";
import { GoogleGenAI, Type } from "@google/genai";
import { EdgeTTS } from "edge-tts-universal";
import dotenv from "dotenv";

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = 3000;

app.use(express.json());

// Initialize Gemini API Client
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      "User-Agent": "aistudio-build",
    },
  },
});

// 1. Text-to-Speech endpoint (Single paragraph with optional sentence-to-sentence pause)
app.post("/api/tts", async (req, res) => {
  try {
    const { text, voice, rate = "+0%", pitch = "+0Hz", pauseMs = 0 } = req.body;

    if (!text || typeof text !== "string") {
      return res.status(400).json({ error: "Text is required and must be a string." });
    }

    const tprint = text.length > 30 ? text.substring(0, 30) + "..." : text;
    console.log(`[TTS] Synthesizing: "${tprint}" with voice: ${voice}, rate: ${rate}, pitch: ${pitch}, pauseMs: ${pauseMs}`);

    // Determine if we should split the text into sentences for custom pauses
    let sentences: string[] = [];
    if (pauseMs > 0) {
      let current = "";
      for (let i = 0; i < text.length; i++) {
        const char = text[i];
        current += char;
        if (char === "။" || char === "." || char === "!" || char === "?" || char === "\n") {
          const trimmed = current.trim();
          if (trimmed) {
            sentences.push(trimmed);
          }
          current = "";
        }
      }
      const trimmedLast = current.trim();
      if (trimmedLast) {
        sentences.push(trimmedLast);
      }
    }

    let buffer: Buffer;

    if (sentences.length > 1 && pauseMs > 0) {
      console.log(`[TTS Paragraph] Splitting paragraph into ${sentences.length} sentences with ${pauseMs}ms pause.`);
      const audioBuffers: Buffer[] = [];

      for (let i = 0; i < sentences.length; i++) {
        const sentence = sentences[i];
        try {
          const tts = new EdgeTTS(sentence, voice || "my-MM-NilarNeural", {
            rate: rate,
            pitch: pitch,
          });
          const { audio } = await tts.synthesize();
          const arrayBuffer = await audio.arrayBuffer();
          audioBuffers.push(Buffer.from(arrayBuffer));

          // Inject custom silence/pause
          if (i < sentences.length - 1) {
            const silenceBytes = Math.max(100, Math.round(pauseMs * 2.66));
            const silenceBuffer = Buffer.alloc(silenceBytes, 0);
            audioBuffers.push(silenceBuffer);
          }
        } catch (sentenceError) {
          console.error(`[TTS Paragraph Sentence ${i} Error]:`, sentenceError);
        }
      }

      if (audioBuffers.length === 0) {
        throw new Error("Failed to synthesize any sentence of the paragraph.");
      }
      buffer = Buffer.concat(audioBuffers);
    } else {
      // Synthesize as a single continuous block
      const tts = new EdgeTTS(text, voice || "my-MM-NilarNeural", {
        rate: rate,
        pitch: pitch,
      });

      const { audio } = await tts.synthesize();
      const arrayBuffer = await audio.arrayBuffer();
      buffer = Buffer.from(arrayBuffer);
    }

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", buffer.length);
    res.send(buffer);
  } catch (error: any) {
    console.error("[TTS Error]:", error);
    res.status(500).json({ error: error.message || "Failed to synthesize speech." });
  }
});

// 2. Dialogue Text-to-Speech endpoint (Concatenates multiple lines into a single audio stream)
app.post("/api/tts/dialogue", async (req, res) => {
  try {
    const { lines, pauseMs = 500 } = req.body;

    if (!lines || !Array.isArray(lines) || lines.length === 0) {
      return res.status(400).json({ error: "Lines array is required." });
    }

    console.log(`[TTS Dialogue] Synthesizing dialogue with ${lines.length} lines, pauseMs: ${pauseMs}`);

    const audioBuffers: Buffer[] = [];

    // Synthesize each line sequentially
    for (let i = 0; i < lines.length; i++) {
      const { text, voice, rate = "+0%", pitch = "+0Hz" } = lines[i];
      if (!text) continue;

      // Defensively resolve voice to prevent NoAudioReceived for mismatched/undefined voices
      let resolvedVoice = voice;
      if (!resolvedVoice || typeof resolvedVoice !== "string") {
        resolvedVoice = "my-MM-NilarNeural";
      } else {
        const lowerVoice = resolvedVoice.toLowerCase();
        if (lowerVoice.includes("nilar")) {
          resolvedVoice = "my-MM-NilarNeural";
        } else if (lowerVoice.includes("thiha")) {
          resolvedVoice = "my-MM-ThihaNeural";
        } else if (lowerVoice.includes("emma") || lowerVoice.includes("female")) {
          resolvedVoice = "en-US-EmmaMultilingualNeural";
        } else if (lowerVoice.includes("william") || lowerVoice.includes("brian") || lowerVoice.includes("male")) {
          resolvedVoice = "en-AU-WilliamMultilingualNeural";
        } else if (!["my-MM-NilarNeural", "my-MM-ThihaNeural", "en-US-EmmaMultilingualNeural", "en-AU-WilliamMultilingualNeural"].includes(resolvedVoice)) {
          resolvedVoice = "my-MM-NilarNeural";
        }
      }

      try {
        const tts = new EdgeTTS(text, resolvedVoice, { rate, pitch });
        const { audio } = await tts.synthesize();
        const arrayBuffer = await audio.arrayBuffer();
        audioBuffers.push(Buffer.from(arrayBuffer));

        // Inject a custom pause/silence between lines if there are more lines
        if (i < lines.length - 1) {
          // A custom quiet MP3 padding chunk scaled to requested pauseMs (approx. 2.66 bytes per ms)
          const silenceBytes = Math.max(100, Math.round(pauseMs * 2.66));
          const silenceBuffer = Buffer.alloc(silenceBytes, 0);
          audioBuffers.push(silenceBuffer);
        }
      } catch (lineError) {
        console.error(`[TTS Dialogue Line ${i} Error]:`, lineError);
        // Continue synthesizing other lines even if one fails
      }
    }

    if (audioBuffers.length === 0) {
      return res.status(500).json({ error: "Failed to synthesize any dialogue line." });
    }

    const finalBuffer = Buffer.concat(audioBuffers);

    res.setHeader("Content-Type", "audio/mpeg");
    res.setHeader("Content-Length", finalBuffer.length);
    res.send(finalBuffer);
  } catch (error: any) {
    console.error("[TTS Dialogue Error]:", error);
    res.status(500).json({ error: error.message || "Failed to synthesize dialogue." });
  }
});

// Robust Local Burmese/English Dialogue Fallback Generator
function generateFallbackDialogue(topic: string, speakers: string[], count: number, style: string) {
  const topicLower = topic.toLowerCase();
  let selectedTemplate: { speaker: string; text: string; textEN: string; emotion: string }[] = [];

  const loveKeywords = ["လွမ်း", "အချစ်", "ရင်ခုန်", "ချစ်", "romantic", "love", "missing", "heart"];
  const sadKeywords = ["ဝမ်းနည်း", "စိတ်မကောင်း", "ငို", "အားငယ်", "sad", "lonely", "sorry", "cry", "grief"];
  const angryKeywords = ["စိတ်ဆိုး", "ရန်ဖြစ်", "ပြဿနာ", "ဒေါသ", "angry", "mad", "fight", "argument", "hate"];

  const hasLove = loveKeywords.some(k => topicLower.includes(k));
  const hasSad = sadKeywords.some(k => topicLower.includes(k));
  const hasAngry = angryKeywords.some(k => topicLower.includes(k));

  if (hasLove) {
    selectedTemplate = [
      { speaker: "Thiha", text: "မင်္ဂလာပါ နီလာ။ ဒီနေ့ တွေ့ရတာ သိပ်လှတာပဲနော်။", textEN: "Hello Nilar! You look absolutely beautiful today.", emotion: "happy" },
      { speaker: "Nilar", text: "မင်္ဂလာပါ သီဟ။ တကယ်ပဲ ပြောနေတာလားဟင်။ ကျွန်မ ရင်ခုန်သွားပြီ။", textEN: "Hello Thiha! Are you really saying that? You make my heart flutter.", emotion: "missing" },
      { speaker: "Thiha", text: "တကယ်ပြောတာပေါ့ နီလာရဲ့။ မင်းရဲ့ အပြုံးလေးက ကျွန်တော့် တစ်နေ့တာကို တောက်ပစေပါတယ်။", textEN: "Of course I am, Nilar. Your beautiful smile always brightens up my day.", emotion: "happy" },
      { speaker: "Nilar", text: "ကျေးဇူးပါ သီဟရယ်။ ဒီလိုစကားလေးတွေ ကြားရတာ တကယ်ပဲ စိတ်ချမ်းသာစရာကောင်းပါတယ်။", textEN: "Thank you, Thiha. Hearing those sweet words makes me feel so happy and warm inside.", emotion: "missing" },
      { speaker: "Thiha", text: "ကျွန်တော်က အမြဲတမ်း မင်းအနားမှာ ရှိနေမှာပါ နီလာ။", textEN: "I will always be right here by your side, Nilar. Don't worry.", emotion: "happy" },
      { speaker: "Nilar", text: "ကျွန်မလည်း သီဟကို အမြဲ သတိရနေမှာပါရှင်။", textEN: "And I will always miss you and hold you in my heart.", emotion: "missing" },
      { speaker: "Thiha", text: "ချစ်တယ် နီလာ။", textEN: "I love you so much, Nilar.", emotion: "happy" }
    ];
  } else if (hasSad) {
    selectedTemplate = [
      { speaker: "Nilar", text: "သီဟ... ကျွန်မ ဒီနေ့ စိတ်ဓာတ်တွေ သိပ်ကျနေတယ်ရှင်။ ဘာလုပ်လုပ် အဆင်မပြေဘူး။", textEN: "Thiha... I am feeling so down today. Nothing seems to go right.", emotion: "sad" },
      { speaker: "Thiha", text: "စိတ်မကောင်းမဖြစ်ပါနဲ့ နီလာရယ်။ ဘဝမှာ အခက်အခဲဆိုတာ ကြုံရတတ်တာပဲလေ။", textEN: "Please don't feel sad, Nilar. Life has its ups and downs, but it will get better.", emotion: "happy" },
      { speaker: "Nilar", text: "ဟုတ်ပါတယ်။ ဒါပေမဲ့ တစ်ခါတလေကျရင် အရမ်းပင်ပန်းပြီး အားငယ်မိတယ်ရှင်။", textEN: "I know, but sometimes it just feels so overwhelming and lonely.", emotion: "sad" },
      { speaker: "Thiha", text: "ကျွန်တော် နားလည်ပါတယ်။ ဒါပေမဲ့ မင်းအနားမှာ ကျွန်တော် အမြဲရှိနေပြီး အားပေးနေမယ်ဆိုတာ မမေ့ပါနဲ့နော်။", textEN: "I completely understand. But remember, I am always here for you to support you.", emotion: "missing" },
      { speaker: "Nilar", text: "သီဟရဲ့ စကားတွေကြောင့် ကျွန်မ တကယ်အားရှိသွားပါပြီ။ ကျေးဇူးအများကြီးတင်ပါတယ်ရှင်။", textEN: "Your words really comfort me and give me strength, Thiha. Thank you so much.", emotion: "happy" },
      { speaker: "Thiha", text: "အားတင်းထားပါ နီလာ. မင်းက တကယ့်ကို အားကောင်းတဲ့သူတစ်ယောက်ပါ။", textEN: "Stay strong, Nilar. You are one of the most resilient people I know.", emotion: "happy" },
      { speaker: "Nilar", text: "ဟုတ်ကဲ့ပါရှင်။ ကျေးဇူးတင်ပါတယ်။", textEN: "Thank you so much. I will do my best.", emotion: "happy" }
    ];
  } else if (hasAngry) {
    selectedTemplate = [
      { speaker: "Thiha", text: "နီလာ... ဘာလို့ ကျွန်တော့်ဖုန်းကို မကိုင်တာလဲ။ စောင့်နေရတာ ဘယ်လောက်ကြာပြီလဲ သိလား။", textEN: "Nilar, why didn't you pick up my calls? Do you know how long I've been waiting?", emotion: "angry" },
      { speaker: "Nilar", text: "ကျွန်မလည်း အလုပ်ရှုပ်နေလို့ပေါ့ သီဟရယ်။ အမြဲတမ်း ဖုန်းပဲ စွပ်စွဲပြီး စိတ်ဆိုးမနေပါနဲ့။", textEN: "I was extremely busy with work, Thiha. Don't always assume the worst and get mad.", emotion: "angry" },
      { speaker: "Thiha", text: "အလုပ်ရှုပ်တာ တစ်ခုတည်းနဲ့တော့ မဟုတ်ပါဘူး။ မင်း ကျွန်တော့်အပေါ် ဂရုမစိုက်တော့တာ သိသာပါတယ်။", textEN: "It's not just about being busy. It's clear that you don't care about me anymore.", emotion: "angry" },
      { speaker: "Nilar", text: "အဲ့လိုမဟုတ်ပါဘူးရှင်။ ဘာလို့ အမြဲ အထင်လွဲနေရတာလဲ။ ကျွန်မ တကယ် စိတ်မကောင်းဖြစ်ရပါတယ်။", textEN: "That is not true. Why do you always misunderstand me? It really makes me sad.", emotion: "sad" },
      { speaker: "Thiha", text: "ဒါဆိုလည်း ရှင်းပြပါဦး။ ဘာလို့ ရှောင်နေတာလဲဆိုတာ။", textEN: "Then explain it to me. Why have you been avoiding me?", emotion: "angry" },
      { speaker: "Nilar", text: "ကျွန်မ မရှောင်ပါဘူးရှင်။ စိတ်အေးအေးထားပြီးမှ နောက်မှ ပြောကြရအောင်။", textEN: "I'm not avoiding you. Let's calm down and talk about this later.", emotion: "sad" }
    ];
  } else {
    selectedTemplate = [
      { speaker: "Thiha", text: "မင်္ဂလာပါ နီလာ။ နေကောင်းလားခင်ဗျာ။", textEN: "Hello Nilar! How are you doing?", emotion: "happy" },
      { speaker: "Nilar", text: "မင်္ဂလာပါ သီဟ။ ကျွန်မ နေကောင်းပါတယ်ရှင်။ သီဟရော နေကောင်းရဲ့လားဟင်။", textEN: "Hello Thiha! I am doing well. How about you?", emotion: "happy" },
      { speaker: "Thiha", text: "နေကောင်းပါတယ်ခင်ဗျာ။ ဒီနေ့ ရာသီဥတု တကယ် သာယာလှပတယ်နော်။", textEN: "I am doing great. The weather today is really lovely and beautiful, isn't it?", emotion: "happy" },
      { speaker: "Nilar", text: "ဟုတ်ပရှင်။ နေသာပြီး လေလေးတဖြူးဖြူးနဲ့ တကယ့်ကို စိတ်ချမ်းသာစရာ ကောင်းပါတယ်။", textEN: "Yes! It's sunny and breezy, truly a wonderful day that brings peace of mind.", emotion: "happy" },
      { speaker: "Thiha", text: "နောက်တစ်ခါကျရင် ကျွန်တော်တို့ အတူတူ လက်ဖက်ရည်ဆိုင် သွားကြရအောင်။", textEN: "Let's go to that nice local tea shop together next time.", emotion: "happy" },
      { speaker: "Nilar", text: "ကောင်းတာပေါ့ သီဟ။ သွားကြတာပေါ့ရှင်။", textEN: "That sounds wonderful, Thiha. I'd love to go with you.", emotion: "happy" },
      { speaker: "Thiha", text: "ပြီးရင် စာအုပ်အသစ်တွေအကြောင်းလည်း အတူတူ ဆွေးနွေးကြမယ်လေ။", textEN: "And we can chat about our latest favorite books as well.", emotion: "happy" }
    ];
  }

  // Slice to count
  let lines: any[] = selectedTemplate.slice(0, count);

  // If there are specific speakers selected, map them and use English/Burmese text dynamically
  if (speakers && speakers.length > 0) {
    lines = lines.map((line, idx) => {
      const sp = speakers[idx % speakers.length];
      const isEnglish = sp.includes("Multilingual");
      return {
        speaker: sp,
        text: isEnglish ? line.textEN : line.text,
        emotion: line.emotion
      };
    });
  }

  return lines;
}

// 3. Dialogue Generation via Gemini API
app.post("/api/dialogue/generate", async (req, res) => {
  const { topic, speakers = ["Nilar", "Thiha"], count = 5, style = "friendly" } = req.body;

  if (!topic) {
    return res.status(400).json({ error: "Topic is required." });
  }

  try {
    console.log(`[Gemini] Generating dialogue on topic: "${topic}" with speakers: ${speakers.join(", ")}`);

    const systemPrompt = `You are a creative dialogue generator. 
Generate a conversation in Burmese (Myanmar language) or English (if appropriate for multilingual speakers) based on the topic.
The conversation MUST consist of exactly ${count} lines.
The characters available are:
- Nilar: female Myanmar speaker
- Thiha: male Myanmar speaker
- Multilingual Female: female English/Multilingual speaker
- Multilingual Male: male English/Multilingual speaker

The style of conversation should be: ${style}.
Return the output as a clean, structured JSON array of dialogue lines.`;

    const response = await ai.models.generateContent({
      model: "gemini-2.0-flash",
      contents: `Topic: "${topic}". Create a creative ${style} conversation with ${count} turns between characters. Available speakers are: ${speakers.join(", ")}.`,
      config: {
        systemInstruction: systemPrompt,
        responseMimeType: "application/json",
        responseSchema: {
          type: Type.ARRAY,
          description: "List of conversation turns",
          items: {
            type: Type.OBJECT,
            properties: {
              speaker: {
                type: Type.STRING,
                description: "The name of the speaker. Must be one of Nilar, Thiha, Multilingual Female, or Multilingual Male.",
              },
              text: {
                type: Type.STRING,
                description: "The text spoken by the character in Myanmar language (Burmese) or English.",
              },
              emotion: {
                type: Type.STRING,
                description: "The emotion of the speaker for this line. Must be one of: happy, sad, angry, missing.",
              }
            },
            required: ["speaker", "text", "emotion"]
          }
        }
      }
    });

    const textResult = response.text;
    if (!textResult) {
      throw new Error("No response text from Gemini");
    }

    const dialogueLines = JSON.parse(textResult.trim());
    res.json({ lines: dialogueLines });
  } catch (error: any) {
    console.warn("[Gemini Dialogue Generation Error, reverting to rich local Burmese/English generator fallback]:", error.message || error);
    try {
      const fallbackLines = generateFallbackDialogue(topic, speakers, count, style);
      console.log(`[Fallback Generator] Successfully generated ${fallbackLines.length} lines on topic "${topic}"`);
      res.json({ lines: fallbackLines });
    } catch (fallbackError: any) {
      console.error("[Fallback Dialogue Generation Critical Error]:", fallbackError);
      res.status(500).json({ error: "Failed to generate dialogue script or fallback." });
    }
  }
});

// Vite Integration
async function startServer() {
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://0.0.0.0:${PORT}`);
  });
}

startServer();
