import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams, useLocation } from 'react-router';
import { Home, Volume2, HelpCircle, Music, Eye } from 'lucide-react';
import * as Icons from 'lucide-react';
import { motion, AnimatePresence } from 'motion/react';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import { PhonemeText } from '@/components/common/PhonemeText';
import { AudioWaveMask } from '@/components/features/AudioWaveMask';
import QuitGameModal from '@/components/ui/QuitGameModal';
import { FeedbackModal } from '@/components/ui/FeedbackModal';
import { useGameSession } from '@/context/GameSessionContext';
import { soundPopData, PhonemeQuestion } from '@/data/soundPopData';
import { getOptionIcon, getOptionIconComponent } from '@/components/features/OptionIconMapper';
import {
  playAzureAudio,
  formatQuestionForTTS,
  formatSoundPopQuestionText,
  getPronunciationCue,
  getSpokenPhonemeSSML,
  type AudioContentType,
} from '@/utils/audioUtils';
import { submitGameSession } from '@/utils/telemetryUtils';
import { useAudioCache } from '@/hooks/useAudioCache';
import { preloadTTSAudio } from '@/lib/ttsClient';
import { toast } from 'sonner';

interface SoundPopProps {
  levelData?: any; // kept for compatibility if needed, but we pull dynamically
  onComplete?: (score: number, total: number) => void;
}

// Fisher-Yates Shuffle algorithm
function shuffleQuestions<T>(array: T[]): T[] {
  const arr = [...array];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export default function SoundPop({}: SoundPopProps) {
  const navigate = useNavigate();
  const { level } = useParams();
  const location = useLocation();
  const { progressorId } = useGameSession();

  const levelStr = level || '1';
  const levelNum = Number(levelStr);

  const activeLevelConfig = soundPopData.find(l => l.level === levelNum) || soundPopData[0];
  const mechanic = activeLevelConfig.mechanic;

  const [currentQuestions, setCurrentQuestions] = useState<PhonemeQuestion[]>([]);
  const [currentQuestionIndex, setCurrentQuestionIndex] = useState(0);
  const [score, setScore] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  
  const currentQuestion = currentQuestions[currentQuestionIndex];
  const wordContext =
    currentQuestion?.word ||
    (typeof currentQuestion?.correctAnswer === 'string' &&
    !['yes', 'no'].includes(currentQuestion.correctAnswer.trim().toLowerCase())
      ? currentQuestion.correctAnswer
      : undefined);
  const rawTargetSound = currentQuestion?.targetSound || activeLevelConfig.targetSound || '';
  const targetAudioText = mechanic === 'binary-single'
    ? currentQuestion?.word || ''
    : rawTargetSound.startsWith('/') && rawTargetSound.endsWith('/')
      ? getSpokenPhonemeSSML(rawTargetSound, wordContext) || rawTargetSound
      : rawTargetSound;
  const soundsToCache = [
    currentQuestion?.word,
    currentQuestion?.word1,
    currentQuestion?.word2,
    currentQuestion?.pronunciationCue || getPronunciationCue(currentQuestion?.targetSound || activeLevelConfig.targetSound, wordContext),
    ...(currentQuestion?.options ? currentQuestion.options.map(o => typeof o === 'string' ? o : o.label) : [])
  ].filter((s): s is string => Boolean(s));

  const { audioCache, isReady: _isReady } = useAudioCache(soundsToCache);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    if (!currentQuestion) return;
    let active = true;
    const targetType = mechanic === 'binary-single' ? 'word' : 'phoneme';
    const questionText = formatQuestionForTTS(levelNum, currentQuestion, activeLevelConfig.targetSound);

    void preloadTTSAudio([targetAudioText], false, targetType)
      .then(async () => {
        if (active) {
          await preloadTTSAudio([questionText], false, 'question');
        }
      })
      .catch((error) => {
        console.warn('[SoundPop] Audio preload failed:', error);
      });

    return () => {
      active = false;
    };
  }, [activeLevelConfig.targetSound, currentQuestion, levelNum, mechanic, targetAudioText]);
  
  // Transition lock and clinical tracking states
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [missedWords, setMissedWords] = useState<string[]>([]);
  const [isQuestionRevealed, setIsQuestionRevealed] = useState(false);
  const [feedbackStatus, setFeedbackStatus] = useState<'correct' | 'wrong' | null>(null);

  useEffect(() => {
    setIsQuestionRevealed(false);
    setFeedbackStatus(null);
  }, [currentQuestionIndex, levelNum]);
  
  // selectedAnswer is string for binary ('yes'|'no'), position ('START'|'MIDDLE'|'END'), option label ('desk'), or 'submitted'
  const [selectedAnswer, setSelectedAnswer] = useState<string | null>(null);
  
  // For select-all / multi-select mechanic
  const [selectedAnswers, setSelectedAnswers] = useState<string[]>([]);

  const [timeElapsed, setTimeElapsed] = useState(0);
  const [showQuitModal, setShowQuitModal] = useState(false);
  // Timer Ref to track absolute elapsed time precisely
  const startTimeRef = useRef<number>(Date.now());

  // Input lock checking helper
  const isLocked = selectedAnswer !== null || isTransitioning || isPlaying;

  // Setup/Reset game questions pool and capture start time
  useEffect(() => {
    startTimeRef.current = Date.now();
    setTimeElapsed(0);
    setCurrentQuestionIndex(0);
    setScore(0);
    setSelectedAnswer(null);
    setSelectedAnswers([]);
    setMissedWords([]);
    setIsTransitioning(false);

    // Retrieve previous missed words from Try Again action state
    const prevMissed = location.state?.missedWords || [];

    const pool = activeLevelConfig.questions;

    // Helper to evaluate if a question was previously missed
    const isMissed = (q: PhonemeQuestion) => {
      if (q.word && prevMissed.includes(q.word)) return true;
      if (q.word1 && q.word2 && prevMissed.includes(`${q.word1}-${q.word2}`)) return true;
      if (q.targetSound && prevMissed.includes(q.targetSound)) return true;
      if (q.options) {
        return q.options.some(opt => {
          const isCorrect = typeof opt === 'string' ? opt === q.correctAnswer : opt.isCorrect;
          const label = typeof opt === 'string' ? opt : opt.label;
          return isCorrect && prevMissed.includes(label);
        });
      }
      return false;
    };

    const missedPool = pool.filter(isMissed);
    const remainingPool = pool.filter(q => !isMissed(q));

    // Shuffle both sets separately
    const shuffledMissed = shuffleQuestions(missedPool);
    const shuffledRemaining = shuffleQuestions(remainingPool);

    // Prioritize missed ones first, then fill remaining slots up to 10
    const combined = [...shuffledMissed, ...shuffledRemaining].slice(0, 10);

    // Final shuffle so missed questions are interspersed randomly
    setCurrentQuestions(shuffleQuestions(combined));
  }, [levelStr, activeLevelConfig, location.state]);

  // Tick the local UI timer display
  useEffect(() => {
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
      setTimeElapsed(elapsed);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  const playIndianAudio = (sound: string, _source: string = 'main', wordContext?: string, contentType?: AudioContentType) => {
    const clickStartedAt = performance.now();
    const spokenText =
      contentType === 'phoneme' && sound.startsWith('/') && sound.endsWith('/')
        ? getSpokenPhonemeSSML(sound, wordContext) || sound
        : sound;
    const cachedAudio =
      audioCache[spokenText] ||
      (contentType === 'word' && wordContext ? audioCache[wordContext] : undefined);

    if (activeAudioRef.current && activeAudioRef.current !== cachedAudio) {
      activeAudioRef.current.pause();
      activeAudioRef.current.currentTime = 0;
      activeAudioRef.current = null;
    }

    if (cachedAudio) {
      setIsPlaying(true);
      activeAudioRef.current = cachedAudio;
      cachedAudio.currentTime = 0;
      cachedAudio.onended = () => setIsPlaying(false);
      cachedAudio.onerror = () => setIsPlaying(false);
      cachedAudio.onplaying = () => {
        console.info('[TTS] click-to-playback', {
          clickToPlaybackMs: Math.round(performance.now() - clickStartedAt),
          preloaded: cachedAudio.readyState >= 3,
        });
      };
      Promise.resolve(cachedAudio.play()).catch(() => {
        cachedAudio.pause();
        if (activeAudioRef.current === cachedAudio) activeAudioRef.current = null;
        playAzureAudio(spokenText, false, contentType, { disableBrowserFallback: true })
          .catch((err) => {
            console.error('[SoundPop] Azure audio playback failed:', err);
            toast.error('Audio playback failed. Please try again.');
          })
          .finally(() => setIsPlaying(false));
      });
    } else {
      setIsPlaying(true);
      playAzureAudio(spokenText, false, contentType, { disableBrowserFallback: true })
        .catch((err) => {
          console.error('[SoundPop] Azure audio playback failed:', err);
          toast.error('Audio playback failed. Please try again.');
        })
        .finally(() => setIsPlaying(false));
    }
  };

  const playQuestionAudio = () => {
    const spoken = formatQuestionForTTS(levelNum, currentQuestion, activeLevelConfig.targetSound);
    playIndianAudio(spoken, 'question', undefined, 'question');
  };

  if (currentQuestions.length === 0) {
    return (
      <div className="min-h-screen bg-background text-foreground flex flex-col items-center justify-center p-8">
        <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-primary mb-4"></div>
        <p className="text-muted-foreground">Loading Voyage...</p>
      </div>
    );
  }

  const totalQuestions = currentQuestions.length;
  const progressPercent = (currentQuestionIndex / totalQuestions) * 100;

  const playSound = () => {
    if (!currentQuestion || isTransitioning) return;
    
    // Determine target sound or word to play
    let textToSpeak = '';
    let contentType: AudioContentType = 'word';
    if (mechanic === 'binary-single') {
      textToSpeak = currentQuestion.word || '';
      contentType = 'word';
    } else {
      textToSpeak = currentQuestion.targetSound || activeLevelConfig.targetSound || '';
      contentType = 'phoneme';
    }
    
    playIndianAudio(textToSpeak, 'main', currentQuestion.word, contentType);
  };

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const advanceQuestion = async (nextScore: number) => {
    setFeedbackStatus(null);
    setSelectedAnswer(null);
    setSelectedAnswers([]);
    setIsTransitioning(false);
    if (currentQuestionIndex < totalQuestions - 1) {
      setCurrentQuestionIndex((prev) => prev + 1);
    } else {
      const elapsedSeconds = Math.floor((Date.now() - startTimeRef.current) / 1000);
      const formattedTime = formatTime(elapsedSeconds);
      const accuracy = totalQuestions > 0 ? Math.round((nextScore / totalQuestions) * 100) : 0;
      const activeId = progressorId || 'demo';

      // 1. Submit telemetry to database FIRST using locally calculated variables
      await submitGameSession({
        progressorId: activeId,
        gameId: 'sound-pop',
        level: levelNum,
        score: nextScore,
        totalQuestions,
        accuracy,
        timeTaken: formattedTime
      });

      // Navigate to /result with final payload including missedWords
      navigate('/result', {
        state: {
          score: nextScore,
          totalQuestions,
          timeTaken: formattedTime,
          gameId: 'sound-pop',
          level: levelNum,
          progressorId: activeId,
          missedWords
        }
      });
    }
  };

  const handleBinaryAnswer = (answer: 'yes' | 'no') => {
    if (isLocked) return;
    setSelectedAnswer(answer);
    setIsTransitioning(true);

    const isCorrect = typeof currentQuestion.correctAnswer === 'string' 
      ? currentQuestion.correctAnswer.toLowerCase() === answer
      : currentQuestion.correctAnswer === answer;
    const nextScore = isCorrect ? score + 1 : score;

    if (isCorrect) {
      setScore(nextScore);
      setFeedbackStatus('correct');
    } else {
      // Record missed identifier dynamically
      let wordLabel = '';
      if (mechanic === 'binary-dual') {
        wordLabel = `${currentQuestion.word1}-${currentQuestion.word2}`;
      } else {
        wordLabel = currentQuestion.word || '';
      }
      setMissedWords((prev) => [...prev, wordLabel]);
      setFeedbackStatus('wrong');
    }

    setTimeout(() => {
      setFeedbackStatus(null);
      advanceQuestion(nextScore);
    }, 2500);
  };

  const handleSelection = (option: string) => {
    if (isTransitioning || feedbackStatus !== null) return;
    setSelectedAnswer(option);
  };

  const handleSubmit = () => {
    if (!selectedAnswer || isTransitioning || feedbackStatus !== null) return;
    setIsTransitioning(true);

    let isCorrect = false;
    let correctLabel = '';

    if (currentQuestion.correctAnswers && Array.isArray(currentQuestion.correctAnswers)) {
      isCorrect = currentQuestion.correctAnswers.some(
        ans => ans.toLowerCase() === selectedAnswer.toLowerCase()
      );
      correctLabel = currentQuestion.correctAnswer || currentQuestion.correctAnswers.join(', ');
    } else if (currentQuestion.correctAnswer && typeof currentQuestion.correctAnswer === 'string') {
      isCorrect = selectedAnswer.toLowerCase() === currentQuestion.correctAnswer.toLowerCase();
      correctLabel = currentQuestion.correctAnswer;
    } else if (currentQuestion.options) {
      const correctOpt = currentQuestion.options.find((o: any) => typeof o === 'object' && o.isCorrect);
      if (correctOpt && typeof correctOpt === 'object') {
        isCorrect = selectedAnswer === correctOpt.label;
        correctLabel = correctOpt.label;
      }
    }

    const nextScore = isCorrect ? score + 1 : score;

    if (isCorrect) {
      setScore(nextScore);
      setFeedbackStatus('correct');
    } else {
      setMissedWords((prev) => [...prev, correctLabel]);
      setFeedbackStatus('wrong');
    }

    setTimeout(() => {
      setFeedbackStatus(null);
      setSelectedAnswer(null);
      advanceQuestion(nextScore);
    }, 2500);
  };


  const toggleSelection = (option: string) => {
    if (isLocked) return;
    setSelectedAnswers(prev => 
      prev.includes(option) ? prev.filter(item => item !== option) : [...prev, option]
    );
  };

  const evaluateMultiSelect = () => {
    if (isLocked) return;
    setSelectedAnswer('submitted');
    setIsTransitioning(true);

    const correctAnswersList = currentQuestion.correctAnswers || (currentQuestion.options
      ? currentQuestion.options
          .filter(o => (typeof o === 'string' ? o === currentQuestion.correctAnswer : o.isCorrect))
          .map(o => (typeof o === 'string' ? o : o.label))
      : []);

    const isCorrect = selectedAnswers.length === correctAnswersList.length && 
                      selectedAnswers.every(ans => correctAnswersList.includes(ans));

    const nextScore = isCorrect ? score + 1 : score;

    if (isCorrect) {
      setScore(nextScore);
      setFeedbackStatus('correct');
    } else {
      const targetSoundText = currentQuestion.targetSound || activeLevelConfig.targetSound;
      const missedLabel = `${targetSoundText}: ${correctAnswersList.join(', ')}`;
      setMissedWords((prev) => [...prev, missedLabel]);
      setFeedbackStatus('wrong');
    }

    setTimeout(() => {
      setFeedbackStatus(null);
      advanceQuestion(nextScore);
    }, 2500);
  };

  const evaluatePosition = (selectedPos: string) => {
    if (isLocked) return;
    setSelectedAnswer(selectedPos);
    setIsTransitioning(true);

    const posTarget = (currentQuestion as any).correctPosition ?? (currentQuestion as any).position;
    const isCorrect = Array.isArray(posTarget)
      ? posTarget.includes(selectedPos) || posTarget.map((p: string) => p.toLowerCase()).includes(selectedPos.toLowerCase()) || posTarget.map((p: string) => p.toUpperCase()).includes(selectedPos.toUpperCase())
      : posTarget === selectedPos || posTarget?.toLowerCase() === selectedPos.toLowerCase() || posTarget?.toUpperCase() === selectedPos.toUpperCase();

    const nextScore = isCorrect ? score + 1 : score;

    if (isCorrect) {
      setScore(nextScore);
      setFeedbackStatus('correct');
    } else {
      setMissedWords((prev) => [...prev, currentQuestion.word || '']);
      setFeedbackStatus('wrong');
    }

    setTimeout(() => {
      setFeedbackStatus(null);
      advanceQuestion(nextScore);
    }, 2500);
  };

  const getIcon = (iconName?: string, optionLabel?: string) => {
    if (iconName && iconName !== 'HelpCircle') {
      const IconComponent = (Icons as any)[iconName];
      if (IconComponent) return IconComponent;
    }
    if (optionLabel) {
      return getOptionIconComponent(optionLabel);
    }
    return HelpCircle;
  };

  const isCorrectBinary = (ans: 'yes' | 'no') => {
    return typeof currentQuestion.correctAnswer === 'string' 
      ? currentQuestion.correctAnswer.toLowerCase() === ans
      : currentQuestion.correctAnswer === ans;
  };

  // Determine instruction title dynamically based on level config
  const getInstructionTitle = () => {
    return (
      currentQuestion.questionText ||
      formatSoundPopQuestionText(levelNum, currentQuestion, activeLevelConfig.targetSound)
    );
  };

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Header */}
      <div className="bg-card border-b border-border px-8 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-4">
            <button
              onClick={() => setShowQuitModal(true)}
              className="p-3 rounded-2xl bg-secondary hover:bg-muted hover:scale-105 active:scale-95 transition-all duration-300"
            >
              <Home className="w-5 h-5" />
            </button>
            <div>
              <h3>Sound Pop</h3>
              <p className="text-sm text-muted-foreground">Level {levelStr}</p>
            </div>
          </div>

          <div className="flex items-center gap-6">
            <div className="text-right">
              <p className="text-sm text-muted-foreground">Time</p>
              <p className="font-medium">{formatTime(timeElapsed)}</p>
            </div>
            <div className="text-right">
              <p className="text-sm text-muted-foreground">Score</p>
              <p className="font-medium">{score}</p>
            </div>
            <ThemeToggle />
          </div>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="bg-muted h-2 w-full">
        <div
          className="h-full bg-primary transition-all duration-300"
          style={{ width: `${progressPercent}%` }}
        />
      </div>

      {/* Game Content */}
      <div className="max-w-2xl sm:max-w-2xl md:max-w-5xl mx-auto px-4 sm:px-4 md:px-8 py-8 sm:py-8 md:py-12 flex flex-col items-center">
        <AnimatePresence mode="wait">
          <motion.div
            key={currentQuestionIndex}
            initial={{ opacity: 0, y: 10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.2 }}
            className="w-full flex flex-col items-center"
          >


            {/* Instruction Title */}
            <div className="relative flex items-center justify-center w-full min-h-[5rem] sm:min-h-[5rem] md:min-h-[6rem] max-w-3xl sm:max-w-3xl md:max-w-4xl mx-auto px-4 mt-4 sm:mt-4 md:mt-4 mb-4 sm:mb-4 md:mb-4">
              {/* Text Container: Add w-full and inset-0 so it doesn't collapse */}
              <div
                className={`absolute inset-0 flex items-center justify-center w-full transition-opacity duration-500 ease-in-out ${
                  isQuestionRevealed ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                }`}
              >
                <h2 className="text-lg sm:text-xl md:text-2xl font-bold text-center font-google-sans text-foreground leading-relaxed px-6 sm:px-6 md:px-12">
                  {getInstructionTitle().split(/(\/[^\/]+\/)/g).map((part, idx) => 
                    part.startsWith('/') && part.endsWith('/') && part.length > 2 
                      ? <PhonemeText key={idx} phoneme={part} /> 
                      : part
                  )}
                </h2>
              </div>

              {/* Soundwave Container: Same layout fix */}
              <div
                className={`absolute inset-0 flex items-center justify-center w-full transition-opacity duration-500 ease-in-out ${
                  !isQuestionRevealed ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                }`}
              >
                <AudioWaveMask variant="main" onClick={playQuestionAudio} />
              </div>

              {/* Unified Toggle Button */}
              <button
                onClick={() => {
                  const nextState = !isQuestionRevealed;
                  setIsQuestionRevealed(nextState);
                  if (!nextState) {
                    playQuestionAudio();
                  }
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-2 rounded-full hover:bg-secondary transition-colors z-20 cursor-pointer"
                aria-label="Toggle Question View"
              >
                {isQuestionRevealed ? (
                  <Volume2 className="w-7 h-7 text-primary hover:scale-110 transition-transform" />
                ) : (
                  <Eye className="w-7 h-7 text-muted-foreground hover:text-primary hover:scale-110 transition-transform" />
                )}
              </button>
            </div>

            <p className="text-muted-foreground mb-12">
              Question {currentQuestionIndex + 1} of {totalQuestions}
            </p>

            {/* Conditionally Render game UI based on mechanic */}
            {mechanic === 'binary-dual' ? (
              <div className="flex flex-col items-center w-full max-w-2xl">
                {/* Dual Sound Cards */}
                <div className="flex flex-col sm:flex-row gap-3 sm:gap-6 md:gap-6 w-full mb-8 sm:mb-12 md:mb-12 justify-center items-stretch">
                  {/* Card 1 */}
                  <button
                    onClick={() => playIndianAudio(currentQuestion.word1 || '', 'word1', currentQuestion.word1, 'word')}
                    disabled={isTransitioning || isPlaying}
                    className={`flex-1 px-8 sm:px-10 md:px-10 py-6 sm:py-8 md:py-8 rounded-[2rem] border-2 bg-primary/10 border-primary/20 hover:border-primary/40 hover:bg-primary/15 hover:scale-105 active:scale-95 transition-all duration-300 flex items-center justify-center gap-5 sm:gap-6 md:gap-6 shadow-md cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[100px] sm:min-h-[140px] md:min-h-[140px] min-w-[100px] sm:min-w-[140px] md:min-w-[140px]`}
                  >
                    <div className="relative flex items-center justify-center w-full min-w-[8rem] sm:min-w-[10rem] md:min-w-[10rem] min-h-[2rem] sm:min-h-[3rem] md:min-h-[3rem]">
                      <div
                        className={`absolute inset-0 flex items-center justify-center w-full transition-opacity duration-500 ease-in-out ${
                          isQuestionRevealed ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                        }`}
                      >
                        <h1 className="text-2xl sm:text-3xl md:text-3xl font-extrabold tracking-wide uppercase text-foreground font-google-sans text-center">
                          {currentQuestion.word1}
                        </h1>
                      </div>
                      <div
                        className={`absolute inset-0 flex items-center justify-center w-full transition-opacity duration-500 ease-in-out ${
                          !isQuestionRevealed ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                        }`}
                      >
                        <AudioWaveMask variant="option" />
                      </div>
                    </div>
                    <div className="w-8 sm:w-10 md:w-10 h-8 sm:h-10 md:h-10 rounded-full bg-white dark:bg-muted shadow-md flex items-center justify-center text-primary transition-transform duration-300 shrink-0">
                      <Music className="w-4 sm:w-5 md:w-5 animate-in zoom-in" />
                    </div>
                  </button>

                  {/* Card 2 */}
                  <button
                    onClick={() => playIndianAudio(currentQuestion.word2 || '', 'word2', currentQuestion.word2, 'word')}
                    disabled={isTransitioning || isPlaying}
                    className={`flex-1 px-8 sm:px-10 md:px-10 py-6 sm:py-8 md:py-8 rounded-[2rem] border-2 bg-primary/10 border-primary/20 hover:border-primary/40 hover:bg-primary/15 hover:scale-105 active:scale-95 transition-all duration-300 flex items-center justify-center gap-5 sm:gap-6 md:gap-6 shadow-md cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[100px] sm:min-h-[140px] md:min-h-[140px] min-w-[100px] sm:min-w-[140px] md:min-w-[140px]`}
                  >
                    <div className="relative flex items-center justify-center w-full min-w-[8rem] sm:min-w-[10rem] md:min-w-[10rem] min-h-[2rem] sm:min-h-[3rem] md:min-h-[3rem]">
                      <div
                        className={`absolute inset-0 flex items-center justify-center w-full transition-opacity duration-500 ease-in-out ${
                          isQuestionRevealed ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                        }`}
                      >
                        <h1 className="text-2xl sm:text-3xl md:text-3xl font-extrabold tracking-wide uppercase text-foreground font-google-sans text-center">
                          {currentQuestion.word2}
                        </h1>
                      </div>
                      <div
                        className={`absolute inset-0 flex items-center justify-center w-full transition-opacity duration-500 ease-in-out ${
                          !isQuestionRevealed ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                        }`}
                      >
                        <AudioWaveMask variant="option" />
                      </div>
                    </div>
                    <div className="w-8 sm:w-10 md:w-10 h-8 sm:h-10 md:h-10 rounded-full bg-white dark:bg-muted shadow-md flex items-center justify-center text-primary transition-transform duration-300 shrink-0">
                      <Music className="w-4 sm:w-5 md:w-5 animate-in zoom-in" />
                    </div>
                  </button>
                </div>

                {/* YES / NO buttons */}
                <div className="flex gap-3 sm:gap-6 md:gap-6 w-full justify-center max-w-md">
                  <button
                    onClick={() => handleBinaryAnswer('yes')}
                    disabled={isLocked}
                    className={`flex-1 h-24 sm:h-28 md:h-32 rounded-2xl border-2 text-xl sm:text-2xl md:text-2xl font-bold transition-all duration-300 flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed ${
                      selectedAnswer === null
                        ? 'border-border bg-card hover:border-green-500 hover:bg-green-500/10 hover:scale-105 active:scale-95 text-foreground'
                        : selectedAnswer === 'yes'
                          ? isCorrectBinary('yes')
                            ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                            : 'border-red-500 bg-red-500/15 text-red-600 dark:text-red-400'
                          : isCorrectBinary('yes')
                            ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                            : 'border-border bg-card opacity-50 text-foreground'
                    }`}
                  >
                    <span className="flex items-center gap-1 sm:gap-2 md:gap-2">
                      {getOptionIcon('yes')}
                      <span>YES</span>
                    </span>
                  </button>
                  <button
                    onClick={() => handleBinaryAnswer('no')}
                    disabled={isLocked}
                    className={`flex-1 h-24 sm:h-28 md:h-32 rounded-2xl border-2 text-xl sm:text-2xl md:text-2xl font-bold transition-all duration-300 flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed ${
                      selectedAnswer === null
                        ? 'border-border bg-card hover:border-red-500 hover:bg-red-500/10 hover:scale-105 active:scale-95 text-foreground'
                        : selectedAnswer === 'no'
                          ? isCorrectBinary('no')
                            ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                            : 'border-red-500 bg-red-500/15 text-red-600 dark:text-red-400'
                          : isCorrectBinary('no')
                            ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                            : 'border-border bg-card opacity-50 text-foreground'
                    }`}
                  >
                    <span className="flex items-center gap-1 sm:gap-2 md:gap-2">
                      {getOptionIcon('no')}
                      <span>NO</span>
                    </span>
                  </button>
                </div>
              </div>
            ) : mechanic === 'binary-single' ? (
              <div className="flex flex-col items-center w-full max-w-md">
                {currentQuestion.word && (
                  <div className="flex flex-col items-center mb-6 sm:mb-8 md:mb-8 w-full">
                    <button
                      onClick={playSound}
                      disabled={isTransitioning || isPlaying}
                      className={`px-10 sm:px-12 md:px-12 py-5 sm:py-6 md:py-6 rounded-[2rem] border-2 bg-primary/10 border-primary/20 hover:border-primary/40 hover:bg-primary/15 hover:scale-105 active:scale-95 transition-all duration-300 flex items-center justify-center gap-5 sm:gap-6 md:gap-6 shadow-md cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed min-h-[5rem] sm:min-h-[6rem] md:min-h-[6rem] min-w-[12rem] sm:min-w-[14rem] md:min-w-[16rem]`}
                    >
                      <div className="relative flex items-center justify-center w-full min-w-[10rem] sm:min-w-[12rem] md:min-w-[12rem] min-h-[3rem] sm:min-h-[3.5rem] md:min-h-[3.5rem]">
                        <div
                          className={`absolute inset-0 flex items-center justify-center w-full transition-opacity duration-500 ease-in-out ${
                            isQuestionRevealed ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                          }`}
                        >
                          <h1 className="text-3xl sm:text-4xl md:text-5xl font-extrabold tracking-wide uppercase text-foreground font-google-sans text-center">
                            {currentQuestion.word}
                          </h1>
                        </div>
                        <div
                          className={`absolute inset-0 flex items-center justify-center w-full transition-opacity duration-500 ease-in-out ${
                            !isQuestionRevealed ? 'opacity-100 z-10' : 'opacity-0 z-0 pointer-events-none'
                          }`}
                        >
                          <AudioWaveMask variant="option" />
                        </div>
                      </div>
                      <div className="w-8 sm:w-10 md:w-10 h-8 sm:h-10 md:h-10 rounded-full bg-white dark:bg-muted shadow-md flex items-center justify-center text-primary transition-transform duration-300 shrink-0">
                        <Music className="w-4 sm:w-5 md:w-5" />
                      </div>
                    </button>
                    <p className="text-xs sm:text-sm mt-3 sm:mt-4 text-muted-foreground font-sans tracking-wide">
                      Listen carefully and choose your answer.
                    </p>
                  </div>
                )}

                <div className="flex gap-3 sm:gap-6 md:gap-6 w-full justify-center">
                  <button
                    onClick={() => handleBinaryAnswer('yes')}
                    disabled={isLocked}
                    className={`flex-1 h-24 sm:h-28 md:h-32 rounded-2xl border-2 text-xl sm:text-2xl md:text-2xl font-bold transition-all duration-300 flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed ${
                      selectedAnswer === null
                        ? 'border-border bg-card hover:border-green-500 hover:bg-green-500/10 hover:scale-105 active:scale-95 text-foreground'
                        : selectedAnswer === 'yes'
                          ? isCorrectBinary('yes')
                            ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                            : 'border-red-500 bg-red-500/15 text-red-600 dark:text-red-400'
                          : isCorrectBinary('yes')
                            ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                            : 'border-border bg-card opacity-50 text-foreground'
                    }`}
                  >
                    <span className="flex items-center gap-1 sm:gap-2 md:gap-2">
                      {getOptionIcon('yes')}
                      <span>YES</span>
                    </span>
                  </button>
                  <button
                    onClick={() => handleBinaryAnswer('no')}
                    disabled={isLocked}
                    className={`flex-1 h-24 sm:h-28 md:h-32 rounded-2xl border-2 text-xl sm:text-2xl md:text-2xl font-bold transition-all duration-300 flex items-center justify-center disabled:opacity-50 disabled:cursor-not-allowed ${
                      selectedAnswer === null
                        ? 'border-border bg-card hover:border-red-500 hover:bg-red-500/10 hover:scale-105 active:scale-95 text-foreground'
                        : selectedAnswer === 'no'
                          ? isCorrectBinary('no')
                            ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                            : 'border-red-500 bg-red-500/15 text-red-600 dark:text-red-400'
                          : isCorrectBinary('no')
                            ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                            : 'border-border bg-card opacity-50 text-foreground'
                    }`}
                  >
                    <span className="flex items-center gap-1 sm:gap-2 md:gap-2">
                      {getOptionIcon('no')}
                      <span>NO</span>
                    </span>
                  </button>
                </div>
              </div>
            ) : (mechanic === 'select-all' || mechanic === 'multi-select') ? (
              <div className="flex flex-col items-center w-full max-w-4xl">
              <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6 md:gap-6 w-full mb-6 sm:mb-8 md:mb-8">
                {currentQuestion.options?.map((option: any, idx: number) => {
                    const optionLabel = typeof option === 'string' ? option : option.label;
                    const optionIcon = typeof option === 'string' ? undefined : option.icon;
                    const Icon = getIcon(optionIcon, optionLabel);
                    const isSelected = selectedAnswers.includes(optionLabel);
                    const correctAnswersList = currentQuestion.correctAnswers || (currentQuestion.options ? currentQuestion.options.filter((o: any) => (typeof o === 'string' ? o === currentQuestion.correctAnswer : o.isCorrect)).map((o: any) => (typeof o === 'string' ? o : o.label)) : []);
                    const isOptionCorrect = correctAnswersList.includes(optionLabel);
                    
                    let cardStyles = 'border-border bg-card hover:shadow-xl hover:scale-105 active:scale-95 text-foreground';
                    
                    if (selectedAnswer !== null) {
                      // After submit feedback mode
                      if (isOptionCorrect) {
                        cardStyles = 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400';
                      } else if (isSelected) {
                        cardStyles = 'border-red-500 bg-red-500/15 text-red-600 dark:text-red-400';
                      } else {
                        cardStyles = 'border-border bg-card opacity-50 text-foreground';
                      }
                    } else if (isSelected) {
                      // Selected state before submit
                      cardStyles = 'border-primary bg-primary/10 text-foreground scale-105';
                    }

                    return (
                      <button
                        key={idx}
                        onClick={() => toggleSelection(optionLabel)}
                        disabled={isLocked}
                        className={`p-4 sm:p-8 md:p-8 rounded-2xl border-2 transition-all duration-300 flex flex-col items-center relative disabled:cursor-not-allowed ${cardStyles}`}
                      >
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            playIndianAudio(optionLabel, `option-${idx}`, optionLabel, 'word');
                          }}
                          disabled={isTransitioning || isPlaying}
                          className="absolute top-3 sm:top-4 md:top-4 right-3 sm:right-4 md:right-4 p-2 rounded-full hover:bg-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          aria-label="Listen to word"
                        >
                          <Volume2 className="w-4 sm:w-5 md:w-5 h-4 sm:h-5 md:h-5 text-muted-foreground hover:text-primary" />
                        </button>
                        <div className={`w-14 sm:w-20 md:w-20 h-14 sm:h-20 md:h-20 mx-auto mb-2 sm:mb-4 md:mb-4 rounded-2xl flex items-center justify-center ${
                          (selectedAnswer !== null && isOptionCorrect) || (selectedAnswer === null && isSelected)
                            ? 'bg-primary/20 text-primary'
                            : 'bg-primary/10 text-primary'
                        }`}>
                          <Icon className="w-8 sm:w-12 md:w-12 h-8 sm:h-12 md:h-12" />
                        </div>
                        <h3 className="font-bold text-center text-sm sm:text-xl md:text-xl uppercase flex items-center gap-1 sm:gap-2 md:gap-2 justify-center">
                          <span>{isQuestionRevealed ? optionLabel : '???'}</span>
                        </h3>
                      </button>
                    );
                  })}
                </div>

                <button
                  onClick={evaluateMultiSelect}
                  disabled={selectedAnswers.length === 0 || selectedAnswer !== null || isTransitioning || isPlaying}
                  className={`px-10 sm:px-12 md:px-12 py-4 sm:py-5 md:py-5 rounded-2xl font-bold text-base sm:text-xl md:text-xl text-white shadow-xl transition-all duration-300 ${
                    selectedAnswers.length === 0 || selectedAnswer !== null || isTransitioning || isPlaying
                      ? 'bg-muted border border-border text-muted-foreground cursor-not-allowed opacity-50'
                      : 'bg-[#FF6347] hover:bg-[#FF6347]/90 hover:scale-105 active:scale-95'
                  }`}
                >
                  Submit Answer
                </button>
              </div>
            ) : (mechanic as string) === 'position' ? (
              <div className="flex flex-col sm:flex-row gap-3 sm:gap-6 md:gap-6 w-full max-w-2xl sm:max-w-2xl md:max-w-3xl justify-center">
                {(['START', 'MIDDLE', 'END'] as const).map((pos) => {
                  const label = pos === 'START' ? 'BEGINNING' : pos;
                  const isSelected = selectedAnswer === pos;
                  let cardStyles = 'border-border bg-card hover:shadow-xl hover:scale-105 active:scale-95 text-foreground';
                  if (selectedAnswer !== null) {
                    const posTarget = (currentQuestion as any).correctPosition ?? (currentQuestion as any).position;
                    const isPosCorrect = Array.isArray(posTarget)
                      ? posTarget.includes(pos) || posTarget.map((p: string) => p.toUpperCase()).includes(pos) || (pos === 'START' && posTarget.map((p: string) => p.toUpperCase()).includes('BEGINNING')) || (pos === 'MIDDLE' && posTarget.map((p: string) => p.toUpperCase()).includes('MIDDLE')) || (pos === 'END' && posTarget.map((p: string) => p.toUpperCase()).includes('END'))
                      : posTarget === pos || posTarget?.toUpperCase() === pos || (pos === 'START' && posTarget?.toUpperCase() === 'BEGINNING') || (pos === 'MIDDLE' && posTarget?.toUpperCase() === 'MIDDLE') || (pos === 'END' && posTarget?.toUpperCase() === 'END');
                    if (isSelected) {
                      cardStyles = isPosCorrect
                        ? 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400'
                        : 'border-red-500 bg-red-500/15 text-red-600 dark:text-red-400';
                    } else if (isPosCorrect) {
                      cardStyles = 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400';
                    } else {
                      cardStyles = 'border-border bg-card opacity-50 text-foreground';
                    }
                  }

                  return (
                    <button
                      key={pos}
                      onClick={() => evaluatePosition(pos)}
                      disabled={isLocked}
                      className={`flex-1 p-4 sm:p-8 md:p-8 rounded-[2rem] border-2 font-bold text-base sm:text-2xl md:text-2xl transition-all duration-300 flex items-center justify-center shadow-lg ${cardStyles}`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            ) : (
              <div className="flex flex-col items-center w-full max-w-2xl sm:max-w-2xl md:max-w-4xl">
                <div className="grid grid-cols-2 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6 md:gap-6 w-full mb-6 sm:mb-8 md:mb-8">
                  {currentQuestion.options?.map((option: any, idx: number) => {
                    const optionLabel = typeof option === 'string' ? option : option.label;
                    const optionIcon = typeof option === 'string' ? undefined : option.icon;
                    const Icon = getIcon(optionIcon, optionLabel);
                    const isSelected = selectedAnswer === optionLabel;
                    const isOptionCorrect = typeof option === 'string'
                      ? (currentQuestion.correctAnswers && Array.isArray(currentQuestion.correctAnswers)
                          ? currentQuestion.correctAnswers.some((ans: string) => ans.toLowerCase() === option.toLowerCase())
                          : option.toLowerCase() === currentQuestion.correctAnswer?.toLowerCase())
                      : option.isCorrect;

                    let cardStyles = 'border-border bg-card hover:shadow-xl hover:scale-105 active:scale-95 text-foreground';
                    if (isTransitioning && selectedAnswer !== null) {
                      if (isOptionCorrect) {
                        cardStyles = 'border-green-500 bg-green-500/15 text-green-600 dark:text-green-400';
                      } else if (isSelected) {
                        cardStyles = 'border-red-500 bg-red-500/15 text-red-600 dark:text-red-400';
                      } else {
                        cardStyles = 'border-border bg-card opacity-50 text-foreground';
                      }
                    } else if (isSelected) {
                      cardStyles = 'border-primary bg-primary/10 text-foreground scale-105';
                    }

                    return (
                      <button
                        key={idx}
                        onClick={() => handleSelection(optionLabel)}
                        disabled={isTransitioning || feedbackStatus !== null}
                        className={`p-4 sm:p-8 md:p-8 rounded-2xl border-2 transition-all duration-300 flex flex-col items-center relative disabled:cursor-not-allowed ${cardStyles}`}
                      >
                        <button
                          onClick={(e) => {
                            e.stopPropagation();
                            playIndianAudio(optionLabel, `option-${idx}`, optionLabel, 'word');
                          }}
                          disabled={isTransitioning || isPlaying}
                          className="absolute top-3 sm:top-4 md:top-4 right-3 sm:right-4 md:right-4 p-2 rounded-full hover:bg-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                          aria-label="Listen to word"
                        >
                          <Volume2 className="w-4 sm:w-5 md:w-5 h-4 sm:h-5 md:h-5 text-muted-foreground hover:text-primary" />
                        </button>
                        <div className={`w-14 sm:w-20 md:w-20 h-14 sm:h-20 md:h-20 mx-auto mb-2 sm:mb-4 md:mb-4 rounded-2xl flex items-center justify-center ${
                          (isTransitioning && selectedAnswer !== null && isOptionCorrect) || (!isTransitioning && isSelected)
                            ? 'bg-primary/20 text-primary'
                            : 'bg-primary/10 text-primary'
                        }`}>
                          <Icon className="w-8 sm:w-12 md:w-12 h-8 sm:h-12 md:h-12" />
                        </div>
                        <h3 className="font-bold text-center text-sm sm:text-xl md:text-xl uppercase flex items-center gap-1 sm:gap-2 md:gap-2 justify-center">
                          <span>{isQuestionRevealed ? optionLabel : '???'}</span>
                        </h3>
                      </button>
                    );
                  })}
                </div>

                <button
                  onClick={handleSubmit}
                  disabled={!selectedAnswer || isTransitioning || feedbackStatus !== null}
                  className={`px-10 sm:px-12 md:px-12 py-4 sm:py-5 md:py-5 rounded-2xl font-bold text-base sm:text-xl md:text-xl text-white shadow-xl transition-all duration-300 ${
                    !selectedAnswer || isTransitioning || feedbackStatus !== null
                      ? 'bg-muted border border-border text-muted-foreground cursor-not-allowed opacity-50'
                      : 'bg-[#FF6347] hover:bg-[#FF6347]/90 hover:scale-105 active:scale-95'
                  }`}
                >
                  Submit Answer
                </button>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
        <QuitGameModal
          isOpen={showQuitModal}
          onClose={() => setShowQuitModal(false)}
          onConfirm={() => navigate(-1)}
        />
        <FeedbackModal status={feedbackStatus} />
      </div>
    </div>
  );
}
