import { useState, useRef } from "react";
import "./App.css";
import { safeStreamSummary } from "./llamastream";

function App() {
  const [isRecording, setIsRecording] = useState(false);
  const [transcription, setTranscription] = useState("");
  const [summary, setSummary] = useState("");
  const [isPaused, setIsPaused] = useState(false);

  const recognitionRef = useRef(null);
  const abortRef = useRef(null);
  const isPausedRef = useRef(false);

  const setPausedState = (value) => {
    setIsPaused(value);
    isPausedRef.current = value;
  };

  // ----- CALCUL SMART SCHEDULE -----
  const updateSummary = async (fullText) => {
    if (abortRef.current) abortRef.current.abort();
    await new Promise((r) => setTimeout(r, 80));

    const controller = new AbortController();
    abortRef.current = controller;

    safeStreamSummary(
      fullText,
      (finalResult) => {
        if (controller.signal.aborted) return;
        if (isPausedRef.current) return;

        // Toujours remplacer ENTIEREMENT
        setSummary(finalResult);
      },
      controller.signal
    );
  };

  // ----- START RECORD -----
  const startRecording = () => {
    if (isRecording) return;

    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;

    if (!SpeechRecognition) {
      alert("La SpeechRecognition n'est pas supportée par ton navigateur.");
      return;
    }

    // Création unique du micro
    if (!recognitionRef.current) {
      const recognition = new SpeechRecognition();
      recognitionRef.current = recognition;

      recognition.continuous = true;
      recognition.lang = "fr-FR";
      recognition.interimResults = true;

      recognition.onresult = (event) => {
        const fullText = Array.from(event.results)
          .map((r) => r[0].transcript)
          .join("");

        setTranscription(fullText);
        updateSummary(fullText);
      };

      // Empêche la coupure automatique
      recognition.onend = () => {
        if (isRecording && !isPausedRef.current) {
          recognition.start();
        }
      };
    }

    recognitionRef.current.start();

    setIsRecording(true);
    setPausedState(false);
  };

  // ----- STOP / PAUSE -----
  const stopRecording = () => {
    if (!isRecording) return;

    setIsRecording(false);
    setPausedState(true);

    recognitionRef.current?.stop();
    abortRef.current?.abort();
  };

  // ----- RESET -----
  const handleReset = () => {
    abortRef.current?.abort();
    recognitionRef.current?.stop();

    setPausedState(false);
    setTranscription("");
    setSummary("");
    setIsRecording(false);
  };

  // ----- RESUME -----
  const handleResume = () => {
    if (!transcription.trim()) return;

    setPausedState(false);
    setIsRecording(true);

    recognitionRef.current?.start();
    updateSummary(transcription);
  };

  return (
    <>
      <div className="card">
        {!isPaused && (
          <button onClick={isRecording ? stopRecording : startRecording}>
            {isRecording ? "Arrêter" : "Démarrer"}
          </button>
        )}

        {isPaused && (
          <div style={{ display: "flex", gap: 10 }}>
            <button onClick={handleReset}>⟳ Recommencer</button>
            <button onClick={handleResume}>▶ Reprendre</button>
          </div>
        )}
      </div>

      <div style={styles.box}>
        <h3>Transcription :</h3>
        <p>{transcription || "Clique sur Démarrer et parle."}</p>
      </div>

      <div style={styles.summaryBox}>
        <h3>Résumé - Temps réel :</h3>
        <p>
          {summary ||
            "SumMyVoc affichera ici un résumé structuré + un planning."}
        </p>
      </div>
    </>
  );
}

const styles = {
  box: {
    marginTop: 20,
    padding: 15,
    background: "#000",
    borderRadius: 8,
    minHeight: 150,
  },
  summaryBox: {
    marginTop: 20,
    padding: 15,
    background: "#000",
    borderRadius: 8,
    minHeight: 150,
  },
};

export default App;
