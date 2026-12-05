import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Home, Volume2, RotateCcw, X, ArrowRight } from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { toast } from 'sonner';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import { PhonemeText } from '@/components/common/PhonemeText';
import QuitGameModal from '@/components/ui/QuitGameModal';
import { FeedbackModal } from '@/components/ui/FeedbackModal';
import { useGameSession } from '@/context/GameSessionContext';
import { playAzureAudio, type AudioContentType } from '@/utils/audioUtils';
import { fetchTTSAudio } from '@/lib/ttsClient';
import { submitGameSession } from '@/utils/telemetryUtils';
import {
  soundSorterLevelData,
  formatSoundSorterPartForTTS,
  type SorterWord,
} from '@/data/soundSorterData';

// Global list of IPA phonemes and syllables derived from the audited dataset for distractor selection
const ALL_AVAILABLE_PHONEMES: string[] = Array.from(
  new Set(soundSorterLevelData.flatMap((l) => l.words.flatMap((w) => w.parts)))
);

// Fisher-Yates shuffle helper
function shuffleArray<T>(arr: T[]): T[] {
  const copy = [...arr];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

export default function SoundSorter() {
  const navigate = useNavigate();
  const { level } = useParams();
  const { progressorId } = useGameSession();

  const levelStr = level || '1';
  const levelNum = Number(levelStr);

  const levelConfig = soundSorterLevelData.find(l => l.level === levelNum) || soundSorterLevelData[0];

  // Game flow states
  const [questions, setQuestions] = useState<SorterWord[]>([]);
  const [currentIndex, setCurrentIndex] = useState(0);
  const [score, setScore] = useState(0);
  const [timeElapsed, setTimeElapsed] = useState(0);
  const [showQuitModal, setShowQuitModal] = useState(false);
  const [missedWords, setMissedWords] = useState<string[]>([]);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [feedbackStatus, setFeedbackStatus] = useState<'correct' | 'wrong' | null>(null);

  // Question active board state
  const [placedParts, setPlacedParts] = useState<(string | null)[]>([]);
  const [availableSounds, setAvailableSounds] = useState<{ id: number; text: string; isUsed: boolean }[]>([]);
  const [audioCache, setAudioCache] = useState<Record<string, HTMLAudioElement>>({});

  const startTimeRef = useRef<number>(Date.now());
  const cachedAudioUrlsRef = useRef<string[]>([]);
  const cachedAudioElementsRef = useRef<HTMLAudioElement[]>([]);
  const availableSoundTextsKey = JSON.stringify(availableSounds.map(({ text }) => text));

  const resolveTTSText = (sound: string, contentType: AudioContentType = 'word'): string => {
    if (contentType === 'phoneme' || sound.startsWith('/')) {
      const partType = sound.startsWith('/') ? 'phonemes' : 'syllables';
      return formatSoundSorterPartForTTS(sound, partType);
    }
    return sound.trim().toLowerCase();
  };

  // Speak text using pre-fetched Azure audio (no browser speechSynthesis fallback)
  const speak = (sound: string, contentType: AudioContentType = 'word') => {
    const ttsText = resolveTTSText(sound, contentType);
    const cached = audioCache[ttsText];
    const playStrictAzure = () => {
      playAzureAudio(ttsText, false, 'word', { disableBrowserFallback: true }).catch((err) => {
        console.error('[SoundSorter] Azure audio playback failed:', err);
        toast.error('Audio playback failed. Please try again.');
      });
    };

    if (cached) {
      cached.currentTime = 0; // Reset to start
      try {
        Promise.resolve(cached.play()).catch(playStrictAzure);
      } catch (err) {
        console.error('[SoundSorter] Cached audio playback failed:', err);
        playStrictAzure();
      }
    } else {
      playStrictAzure();
    }
  };

  // Initialize Game Board for Level
  useEffect(() => {
    startTimeRef.current = Date.now();
    setTimeElapsed(0);
    setCurrentIndex(0);
    setScore(0);
    setMissedWords([]);
    setIsTransitioning(false);

    // Grab pool, shuffle, and slice 10 questions
    const shuffledPool = shuffleArray(levelConfig.words);
    const selected = shuffledPool.slice(0, 10);
    setQuestions(selected);

    if (selected.length > 0) {
      setupQuestion(selected[0]);
    }
  }, [levelStr]);

  useEffect(() => () => {
    for (const audio of cachedAudioElementsRef.current) {
      audio.pause();
      audio.src = '';
    }
    for (const url of cachedAudioUrlsRef.current) {
      URL.revokeObjectURL(url);
    }
    cachedAudioElementsRef.current = [];
    cachedAudioUrlsRef.current = [];
  }, []);

  // Setup state for active question
  const setupQuestion = (q: SorterWord) => {
    setFeedbackStatus(null);
    setPlacedParts(Array(q.parts.length).fill(null));
    
    // Assume correctPhonemes = q.parts
    let options = [...q.parts];

    // 1. Add Distractor
    const possibleDistractors = ALL_AVAILABLE_PHONEMES.filter(p => {
      if (q.type === 'syllables') return !p.startsWith('/') && !options.includes(p);
      return p.startsWith('/') && !options.includes(p);
    });
    const distractorPool = possibleDistractors.length > 0
      ? possibleDistractors
      : ALL_AVAILABLE_PHONEMES.filter(p => !options.includes(p));
    if (distractorPool.length > 0) {
      const randomDistractor = distractorPool[Math.floor(Math.random() * distractorPool.length)];
      options.push(randomDistractor);
    }

    // 2. Sort Alphabetically
    options.sort((a, b) => a.localeCompare(b));

    // Map to state structure with unique id
    const mapped = options.map((p, idx) => ({
      id: idx,
      text: p,
      isUsed: false
    }));
    setAvailableSounds(mapped);

    // Play target word audio automatically for Audio-Only mode
    if (levelNum >= 6) {
      setTimeout(() => {
        speak(q.word, 'word');
      }, 500);
    }
  };

  // Live Timer
  useEffect(() => {
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
      setTimeElapsed(elapsed);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // Pre-fetch audio for active question and available sounds
  useEffect(() => {
    let active = true;
    const createdUrls: string[] = [];

    const fetchAudio = async () => {
      const currentQ = questions[currentIndex];
      if (!currentQ) return;

      const newEntries: Record<string, HTMLAudioElement> = {};
      const soundsToFetch = [
        ...availableSounds.map((s) => resolveTTSText(s.text, 'phoneme')),
        resolveTTSText(currentQ.word, 'word'),
      ];

      for (const ttsText of soundsToFetch) {
        if (!active) break;
        if (!audioCache[ttsText] && !newEntries[ttsText]) {
          const url = await fetchTTSAudio(ttsText, false, 'word');
          if (url) {
            if (!active) {
              URL.revokeObjectURL(url);
              break;
            }
            createdUrls.push(url);
            newEntries[ttsText] = new Audio(url);
          }
        }
      }
      if (active && Object.keys(newEntries).length > 0) {
        cachedAudioUrlsRef.current.push(...createdUrls);
        cachedAudioElementsRef.current.push(...Object.values(newEntries));
        createdUrls.length = 0;
        setAudioCache(prev => ({ ...prev, ...newEntries }));
      }
    };

    if (questions.length > 0 && availableSounds.length > 0) {
      fetchAudio();
    }

    return () => {
      active = false;
      createdUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [currentIndex, availableSoundTextsKey]);

  // Handle clicking an available part to place in slot
  const handlePartSelect = (partId: number) => {
    if (isTransitioning) return;

    const targetPart = availableSounds.find(p => p.id === partId);
    if (!targetPart || targetPart.isUsed) return;

    // Speak phoneme or syllable on click
    speak(targetPart.text, 'phoneme');

    // Find first empty index in placed slots
    const emptyIdx = placedParts.indexOf(null);
    if (emptyIdx === -1) return;

    // Place part
    const nextPlaced = [...placedParts];
    nextPlaced[emptyIdx] = targetPart.text;
    setPlacedParts(nextPlaced);

    // Mark as used in pool
    setAvailableSounds(prev =>
      prev.map(p => (p.id === partId ? { ...p, isUsed: true } : p))
    );
  };

  // Remove a placed part back to the pool
  const handlePlacedClick = (index: number) => {
    if (isTransitioning) return;

    const value = placedParts[index];
    if (!value) return;

    // Clear from slot
    const nextPlaced = [...placedParts];
    nextPlaced[index] = null;
    setPlacedParts(nextPlaced);

    // Restore to available pool (find first matching text that is marked used)
    setAvailableSounds(prev => {
      const idx = prev.findIndex(p => p.text === value && p.isUsed);
      if (idx !== -1) {
        const copy = [...prev];
        copy[idx] = { ...copy[idx], isUsed: false };
        return copy;
      }
      return prev;
    });
  };

  const handleReset = () => {
    if (isTransitioning || questions.length === 0) return;
    setupQuestion(questions[currentIndex]);
  };

  const handleSubmit = () => {
    if (isTransitioning || questions.length === 0) return;

    const currentQ = questions[currentIndex];
    const isCompleted = placedParts.every(p => p !== null);
    if (!isCompleted) {
      toast.error('Place all sounds before submitting!');
      return;
    }

    setIsTransitioning(true);

    // Verify ordering
    const resultWord = placedParts.join('');
    const correctWord = currentQ.parts.join('');
    const isCorrect = resultWord === correctWord;
    const nextScore = isCorrect ? score + 1 : score;

    if (isCorrect) {
      setScore(nextScore);
      setFeedbackStatus('correct');
    } else {
      // Record missed word
      setMissedWords(prev => [...prev, currentQ.word]);
      setFeedbackStatus('wrong');
    }

    // Advance to next question or complete level after delay
    setTimeout(() => {
      setFeedbackStatus(null);
      const nextIndex = currentIndex + 1;
      if (nextIndex < questions.length) {
        setCurrentIndex(nextIndex);
        setupQuestion(questions[nextIndex]);
        setIsTransitioning(false);
      } else {
        handleLevelComplete(nextScore);
      }
    }, 2500);
  };

  const handleLevelComplete = async (finalScore: number) => {
    const totalQuestionsCount = questions.length;
    const accuracy = totalQuestionsCount > 0 ? Math.round((finalScore / totalQuestionsCount) * 100) : 0;
    
    const elapsedSeconds = Math.floor((Date.now() - startTimeRef.current) / 1000);
    const mins = Math.floor(elapsedSeconds / 60);
    const secs = elapsedSeconds % 60;
    const formattedTime = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;

    const activeId = progressorId || 'demo';

    // 1. Submit telemetry to database FIRST using locally calculated variables
    await submitGameSession({
      progressorId: activeId,
      gameId: 'sound-sorter',
      level: levelNum,
      score: finalScore,
      totalQuestions: totalQuestionsCount,
      accuracy: accuracy,
      timeTaken: formattedTime
    });

    // 3. Navigate to result screen
    navigate('/result', {
      state: {
        score: finalScore,
        totalQuestions: totalQuestionsCount,
        total: totalQuestionsCount,
        timeTaken: formattedTime,
        timeElapsed: elapsedSeconds,
        gameId: 'sound-sorter',
        level: levelNum,
        progressorId: activeId,
        missedWords
      }
    });
  };

  const formatTimeDisplay = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  if (questions.length === 0) {
    return (
      <div className="min-h-screen bg-background text-foreground flex flex-col justify-between">
        <div className="flex-1 flex flex-col items-center justify-center">
          <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-[#FF6347] mb-4"></div>
          <p className="text-muted-foreground font-sans">Preparing Phonics Deck...</p>
        </div>
      </div>
    );
  }

  const currentQ = questions[currentIndex];
  const progressPercent = (currentIndex / questions.length) * 100;
  const isFilled = placedParts.every(p => p !== null);

  return (
    <div className="min-h-screen bg-background text-foreground flex flex-col justify-between">
      {/* Header */}
      <div className="bg-card border-b border-border px-8 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setShowQuitModal(true)}
              className="p-3 rounded-2xl bg-secondary hover:bg-muted hover:scale-105 active:scale-95 transition-all duration-300"
              aria-label="Back"
            >
              <Home className="w-5 h-5" />
            </button>
            <div>
              <h3 className="font-bold text-foreground">Sound Sorter</h3>
              <p className="text-sm text-muted-foreground">Level {levelStr}</p>
            </div>
          </div>

          <div className="flex items-center gap-6">
            <div className="text-right">
              <p className="text-sm text-muted-foreground font-sans">Time</p>
              <p className="font-medium tabular-nums">{formatTimeDisplay(timeElapsed)}</p>
            </div>
            <div className="text-right">
              <p className="text-sm text-muted-foreground font-sans">Score</p>
              <p className="font-medium">{score}/{currentIndex}</p>
            </div>
            <ThemeToggle />
          </div>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="bg-muted h-2 w-full">
        <div
          className="h-full bg-[#FF6347] transition-all duration-300"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Game Content */}
      <div className="flex-1 max-w-2xl sm:max-w-2xl md:max-w-4xl w-full mx-auto px-4 sm:px-4 md:px-6 py-6 sm:py-6 md:py-8 flex flex-col items-center justify-center">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentIndex}
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -15 }}
            transition={{ duration: 0.3 }}
            className="w-full flex flex-col items-center"
          >
            {/* Instructions */}
            <div className="mb-4 sm:mb-6 md:mb-6 text-center max-w-xl">
              <h2 className="text-xl sm:text-xl md:text-2xl font-extrabold font-google-sans leading-tight mb-2">
                {levelConfig.instruction}
              </h2>
              <p className="text-xs sm:text-sm font-sans">
                {levelConfig.description} • Question {currentIndex + 1} of {questions.length}
              </p>
            </div>

            {/* Target Audio Card */}
            <motion.button
              whileHover={{ scale: 1.03 }}
              whileTap={{ scale: 0.98 }}
              onClick={() => speak(currentQ.word, 'word')}
              className="mb-6 sm:mb-8 md:mb-8 p-4 sm:p-4 md:p-6 rounded-[2rem] bg-[#FF6347]/10 border-2 border-[#FF6347]/30 text-foreground flex items-center justify-center gap-3 sm:gap-4 md:gap-4 cursor-pointer hover:border-[#FF6347]/50 shadow-sm"
              title="Click to play target word"
            >
              <div className="w-10 sm:w-12 md:w-14 h-10 sm:h-12 md:h-14 rounded-full bg-[#FF6347] flex items-center justify-center text-white shadow-md">
                <Volume2 className="w-5 sm:w-7 md:w-7 h-5 sm:h-7 md:h-7" />
              </div>
              <div className="text-left">
                <h4 className="font-black text-lg sm:text-xl md:text-xl tracking-wide uppercase text-[#FF6347] font-google-sans">
                  {levelNum <= 5 ? currentQ.word : '???'}
                </h4>
                <p className="text-[10px] text-xs sm:text-xs text-muted-foreground font-sans mt-0.5">
                  Click to hear the blending target
                </p>
              </div>
            </motion.button>

            {/* Drop Zones Slots */}
            <div className="flex flex-wrap justify-center gap-2 sm:gap-4 md:gap-4 mb-8 sm:mb-10 md:mb-10 w-full max-w-xl px-2">
              {placedParts.map((part, idx) => (
                <motion.div
                  key={`slot-${idx}`}
                  layout
                  className={`w-20 sm:w-24 md:w-28 h-20 sm:h-24 md:h-28 rounded-[1.5rem] border-2 flex flex-col items-center justify-center transition-all ${
                    part
                      ? 'border-[#FF6347]/40 bg-[#FF6347]/5 shadow-sm'
                      : 'border-border bg-card'
                  }`}
                >
                  {part ? (
                    <motion.button
                      whileHover={{ scale: 1.05, y: -2 }}
                      whileTap={{ scale: 0.95 }}
                      onClick={() => handlePlacedClick(idx)}
                      className="w-full h-full flex flex-col items-center justify-center p-2 relative text-foreground font-google-sans"
                    >
                      <PhonemeText
                        phoneme={part.toLowerCase()}
                        className="font-bold text-base sm:text-lg md:text-xl lowercase select-none leading-none"
                      />
                      <div className="absolute top-1 sm:top-1.5 md:top-1.5 right-1 sm:right-1.5 md:right-1.5 p-0.5 rounded-full bg-[#FF6347]/10 text-[#FF6347] hover:bg-[#FF6347]/20 transition-colors">
                        <X className="w-2.5 sm:w-3 md:w-3 h-2.5 sm:h-3 md:h-3" />
                      </div>
                    </motion.button>
                  ) : (
                    <span className="text-xs text-muted-foreground font-sans uppercase font-medium tracking-wider select-none">
                      Slot {idx + 1}
                    </span>
                  )}
                </motion.div>
              ))}
            </div>

            {/* Draggable/Selectable Parts Pool */}
            <div className="w-full max-w-xl sm:max-w-xl md:max-w-2xl bg-card/60 backdrop-blur-sm border border-border p-4 sm:p-4 md:p-6 rounded-[2rem] shadow-inner mb-6 sm:mb-8 md:mb-8">
              <p className="text-center text-[10px] text-xs sm:text-xs md:text-xs text-muted-foreground uppercase tracking-widest font-sans font-semibold mb-2 sm:mb-4 md:mb-4">
                Available Sounds
              </p>
              <div className="flex flex-wrap justify-center gap-2 sm:gap-4 md:gap-4">
                {availableSounds.map(part => {
                  return (
                    <motion.button
                      key={`part-${part.id}`}
                      layout
                      whileHover={part.isUsed ? {} : { scale: 1.05, y: -4 }}
                      whileTap={part.isUsed ? {} : { scale: 0.95 }}
                      disabled={part.isUsed}
                      onClick={() => handlePartSelect(part.id)}
                      className={`w-20 sm:w-24 md:w-28 h-20 sm:h-24 md:h-28 rounded-[1.5rem] border-2 flex flex-col items-center justify-center p-2 transition-all relative ${
                        part.isUsed
                          ? 'border-border/30 bg-muted/30 text-muted-foreground/30 opacity-40 cursor-not-allowed'
                          : 'border-border bg-card hover:border-[#FF6347] hover:bg-[#FF6347]/5 hover:shadow-md cursor-pointer'
                      }`}
                    >
                      {!part.isUsed && (
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            speak(part.text, 'phoneme');
                          }}
                          className="absolute bottom-1 sm:bottom-1.5 md:bottom-1.5 right-1 sm:right-1.5 md:right-1.5 p-1 rounded-full bg-background/80 hover:bg-background border border-border/50 text-[#FF6347] shadow-sm z-10"
                          title="Speak sound"
                        >
                          <Volume2 className="w-2.5 sm:w-3.5 md:w-3.5 h-2.5 sm:h-3.5 md:h-3.5" />
                        </button>
                      )}
                      
                      <PhonemeText
                        phoneme={part.text.toLowerCase()}
                        className="font-extrabold text-base sm:text-lg md:text-xl lowercase select-none tracking-wide"
                      />
                    </motion.button>
                  );
                })}
              </div>
            </div>

            {/* Gameplay Actions */}
            <div className="flex items-center gap-2 sm:gap-4 md:gap-4">
              <button
                onClick={handleReset}
                className="flex items-center gap-2 px-5 sm:px-5 md:px-5 py-2.5 sm:py-3 md:py-3 rounded-2xl bg-secondary hover:bg-muted hover:scale-105 active:scale-95 border border-border text-foreground text-sm sm:text-base font-medium transition-all duration-300 cursor-pointer"
              >
                <RotateCcw className="w-3 sm:w-4 md:w-4 h-3 sm:h-4 md:h-4 text-muted-foreground" />
                Reset Board
              </button>

              <button
                onClick={handleSubmit}
                disabled={!isFilled || isTransitioning}
                className={`flex items-center gap-2 px-8 sm:px-8 md:px-8 py-2.5 sm:py-3.5 md:py-3.5 rounded-2xl font-bold text-base text-sm sm:text-base transition-all duration-300 cursor-pointer ${
                  !isFilled || isTransitioning
                    ? 'bg-muted border border-border text-muted-foreground cursor-not-allowed opacity-50'
                    : 'bg-[#FF6347] hover:bg-[#FF6347]/95 hover:scale-105 active:scale-95 text-white shadow-[#FF6347]/20 hover:shadow-lg'
                }`}
              >
                Verify Sequence
                <ArrowRight className="w-3 sm:w-4 md:w-4 h-3 sm:h-4 md:h-4" />
              </button>
            </div>
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Footer */}
      <div className="pb-8 text-center text-xs text-muted-foreground font-sans">
        Sound Voyage Clinical Suite • Phonics Sound Sorter
      </div>
      <QuitGameModal
        isOpen={showQuitModal}
        onClose={() => setShowQuitModal(false)}
        onConfirm={() => navigate(-1)}
      />
      <FeedbackModal status={feedbackStatus} />
    </div>
  );
}
