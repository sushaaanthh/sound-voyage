import { useState, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router';
import { Home, Play, Volume2, Eye, EyeOff } from 'lucide-react';
import { motion } from 'motion/react';
import { ThemeToggle } from '@/components/common/ThemeToggle';
import QuitGameModal from '@/components/ui/QuitGameModal';
import { FeedbackModal } from '@/components/ui/FeedbackModal';
import { useGameSession } from '@/context/GameSessionContext';
import { submitGameSession } from '@/utils/telemetryUtils';
import { soundTrailData, SoundTrailLevel, SoundTrailChain } from '@/data/soundTrailData';
import { playAzureAudio, type AudioContentType } from '@/utils/audioUtils';
import { preloadTTSItems, stopCurrentTTSPlayback } from '@/lib/ttsClient';
import { toast } from 'sonner';

const playCorrectBell = () => {
  const audio = new Audio('/sounds/correct-bell.mp3');
  audio.volume = 0.05;
  audio.play().catch(() => {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(1.0, ctx.currentTime);
      masterGain.connect(ctx.destination);

      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sine';
      osc1.frequency.setValueAtTime(587.33, ctx.currentTime);
      osc1.frequency.exponentialRampToValueAtTime(880, ctx.currentTime + 0.12);
      gain1.gain.setValueAtTime(0.05, ctx.currentTime);
      gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.55);
      osc1.connect(gain1);
      gain1.connect(masterGain);
      osc1.start();
      osc1.stop(ctx.currentTime + 0.55);

      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'triangle';
      osc2.frequency.setValueAtTime(1174.66, ctx.currentTime);
      osc2.frequency.exponentialRampToValueAtTime(1318.51, ctx.currentTime + 0.12);
      gain2.gain.setValueAtTime(0.05, ctx.currentTime);
      gain2.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc2.connect(gain2);
      gain2.connect(masterGain);
      osc2.start();
      osc2.stop(ctx.currentTime + 0.45);
    } catch (e) {
      console.log(e);
    }
  });
};

const playWrongBuzzer = () => {
  const audio = new Audio('/sounds/wrong-buzzer.mp3');
  audio.volume = 0.05;
  audio.play().catch(() => {
    try {
      const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(1.0, ctx.currentTime);
      masterGain.connect(ctx.destination);

      const osc1 = ctx.createOscillator();
      const gain1 = ctx.createGain();
      osc1.type = 'sawtooth';
      osc1.frequency.setValueAtTime(140, ctx.currentTime);
      gain1.gain.setValueAtTime(0.05, ctx.currentTime);
      gain1.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
      osc1.connect(gain1);
      gain1.connect(masterGain);
      osc1.start();
      osc1.stop(ctx.currentTime + 0.4);

      const osc2 = ctx.createOscillator();
      const gain2 = ctx.createGain();
      osc2.type = 'square';
      osc2.frequency.setValueAtTime(155, ctx.currentTime);
      gain2.gain.setValueAtTime(0.05, ctx.currentTime);
      gain2.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
      osc2.connect(gain2);
      gain2.connect(masterGain);
      osc2.start();
      osc2.stop(ctx.currentTime + 0.4);
    } catch (e) {
      console.log(e);
    }
  });
};

export default function SoundTrail() {
  const navigate = useNavigate();
  const { level } = useParams();
  const { progressorId } = useGameSession();

  const levelStr = level || '1';
  const levelNum = Number(levelStr);
  const isWorkingMemoryMode = levelNum >= 6;

  // Retrieve current level configuration
  const currentLevelConfig: SoundTrailLevel =
    soundTrailData.find((l) => l.level === levelNum) || soundTrailData[0];

  // Load only the first 3 questions of the level trail
  const currentLevelData = currentLevelConfig.chains.slice(0, 3);
  const totalQuestions = currentLevelData.length; // Will be 2 or 3

  const [currentRound, setCurrentRound] = useState(0);
  const [score, setScore] = useState(0);
  const [wrongTaps, setWrongTaps] = useState(0);
  const [timeElapsed, setTimeElapsed] = useState(0);
  const [showQuitModal, setShowQuitModal] = useState(false);
  const [feedbackStatus, setFeedbackStatus] = useState<'correct' | 'wrong' | null>(null);
  
  // Game states
  const [nodes, setNodes] = useState<Array<{ word: string; x: number; y: number; index: number }>>([]);
  const [currentChain, setCurrentChain] = useState<SoundTrailChain | null>(null);
  const [currentStepIndex, setCurrentStepIndex] = useState(0); // active step index along the chain: 0 to words.length - 2
  const [userSequence, setUserSequence] = useState<number[]>([]); // nodes reached so far in the trail: [0, 1, 2...]
  const [isPlayingSequence, setIsPlayingSequence] = useState(false);
  const [highlightNodeIndex, setHighlightNodeIndex] = useState<number | null>(null);
  
  // Clinical tracking state
  const [missedWords, setMissedWords] = useState<string[]>([]);
  const [isTransitioning, setIsTransitioning] = useState(false);
  const [roundHasMistake, setRoundHasMistake] = useState(false);
  const [isTrailRevealed, setIsTrailRevealed] = useState(false);

  // Refs
  const startTimeRef = useRef<number>(Date.now());
  const synthContextRef = useRef<AudioContext | null>(null);
  const isPlayingRef = useRef<boolean>(false);

  // Timer tick
  useEffect(() => {
    startTimeRef.current = Date.now();
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - startTimeRef.current) / 1000);
      setTimeElapsed(elapsed);
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  // TTS Speech Synthesis Engine (Single play, slowed rate, strict Azure TTS)
  const speakWord = (word: string, contentType: AudioContentType = 'word'): Promise<void> => {
    const textToSpeak = contentType === 'word' ? word.trim().toLowerCase() : word;
    return playAzureAudio(textToSpeak, false, contentType, { disableBrowserFallback: true }).catch((err) => {
      console.error('[SoundTrail] Azure audio playback failed:', err);
      toast.error('Audio playback failed. Please try again.');
    });
  };

  // Single-play node audio click handler
  const handleNodeClick = async (nodeIdx: number) => {
    if (isPlayingSequence || isTransitioning || !nodes[nodeIdx]) return;
    playSynthBeep(nodeIdx);
    await speakWord(nodes[nodeIdx].word, 'word');
  };

  // Synthesizer note player (Major Pentatonic Pitch Scale)
  const playSynthBeep = (nodeIndex: number) => {
    if (typeof window === 'undefined') return;
    try {
      if (!synthContextRef.current) {
        synthContextRef.current = new (window.AudioContext || (window as any).webkitAudioContext)();
      }
      const ctx = synthContextRef.current;
      if (ctx.state === 'suspended') {
        ctx.resume();
      }

      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      // Pentatonic Scale (C4, D4, E4, G4, A4, C5, D5, E5)
      const frequencies = [261.63, 293.66, 329.63, 392.00, 440.00, 523.25, 587.33, 659.25];
      const freq = frequencies[nodeIndex % frequencies.length] || 261.63;

      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, ctx.currentTime);

      gain.gain.setValueAtTime(0.12, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);

      osc.connect(gain);
      gain.connect(ctx.destination);

      osc.start();
      osc.stop(ctx.currentTime + 0.4);
    } catch (e) {
      console.warn('Web Audio playback failed:', e);
    }
  };

  // Play the auditory cue sequence for the current transition step
  const playCurrentTransition = async () => {
    if (isPlayingSequence || isTransitioning || !currentChain || nodes.length === 0) return;
    setIsPlayingSequence(true);
    setHighlightNodeIndex(null);

    // Initial brief delay
    await new Promise((resolve) => setTimeout(resolve, 300));

    // Under Working Memory Mode, do not repeat the starting word of the transition
    // unless it is the very first step in the chain.
    const skipFirstWord = isWorkingMemoryMode && currentStepIndex > 0;

    if (!skipFirstWord) {
      // Highlight and speak Word 1 (Source node)
      setHighlightNodeIndex(currentStepIndex);
      playSynthBeep(currentStepIndex);
      await speakWord(nodes[currentStepIndex].word, 'word');

      // Short delay between spoken words
      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    // Highlight and speak Word 2 (Destination node)
    setHighlightNodeIndex(currentStepIndex + 1);
    playSynthBeep(currentStepIndex + 1);
    await speakWord(nodes[currentStepIndex + 1].word, 'word');

    // Clear highlights and return control
    setHighlightNodeIndex(null);
    setIsPlayingSequence(false);
  };

  // Setup round nodes and select chain from currentLevelData
  const startNewRound = (roundIdx: number = currentRound) => {
    setIsTransitioning(false);
    setFeedbackStatus(null);
    setUserSequence([0]); // Start at the first node
    setCurrentStepIndex(0);
    setRoundHasMistake(false);
    setIsTrailRevealed(false);
    
    // Pick chain from currentLevelData by index
    const selectedChain = currentLevelData[roundIdx] || currentLevelData[0];
    setCurrentChain(selectedChain);

    // Map words to grid coordinates
    const roundNodes = selectedChain.words.map((word, idx) => ({
      word,
      x: currentLevelConfig.coordinates[idx]?.x || 50,
      y: currentLevelConfig.coordinates[idx]?.y || 50,
      index: idx
    }));
    
    setNodes(roundNodes);
  };

  // Trigger round setup on load or config change
  useEffect(() => {
    setCurrentRound(0);
    setWrongTaps(0);
    setScore(0);
    setMissedWords([]);
    startNewRound(0);
  }, [levelStr, currentLevelConfig]);

  // Preload active round words concurrently so node transitions play without network delay
  useEffect(() => {
    if (nodes.length === 0) return;
    const controller = new AbortController();
    const items = nodes.map((n) => ({
      text: n.word.trim().toLowerCase(),
      isPhoneme: false,
      contentType: 'word',
    }));
    void preloadTTSItems(items, { concurrency: 4, decode: true, signal: controller.signal });
    return () => {
      controller.abort();
    };
  }, [nodes]);

  // Autoplay current step transition when active step index changes
  useEffect(() => {
    // Only play the sequence once when the step changes
    if (isPlayingRef.current || nodes.length === 0 || !currentChain) return;

    const playNewSequence = async () => {
      isPlayingRef.current = true;
      await playCurrentTransition();
      isPlayingRef.current = false;
    };

    playNewSequence();
  }, [currentStepIndex]); // Strictly bound to the step changing

  // Clean up audio on unmount
  useEffect(() => {
    return () => {
      stopCurrentTTSPlayback();
      if (synthContextRef.current) {
        synthContextRef.current.close();
      }
    };
  }, []);

  const handleReplaySequence = () => {
    if (isPlayingSequence || isTransitioning) return;
    playCurrentTransition();
  };

  const handlePositionClick = async (positionValue: number) => {
    if (isPlayingSequence || isTransitioning || !currentChain) return;

    // Check if the chosen position matches the transition changed index
    const expectedPosition = currentChain.positions[currentStepIndex];

    if (positionValue === expectedPosition) {
      // Correct position selected
      playCorrectBell();
      const nextStep = currentStepIndex + 1;
      const nextUserSeq = [...userSequence, nextStep];
      setUserSequence(nextUserSeq);

      if (nextStep === currentChain.words.length - 1) {
        // Reached the final node of the chain: Round completed!
        setIsTransitioning(true);
        const earnedPoint = !roundHasMistake;
        const nextScore = score + (earnedPoint ? 1 : 0);
        setScore(nextScore);

        setFeedbackStatus('correct');

        setTimeout(async () => {
          setFeedbackStatus(null);
          if (currentRound < totalQuestions - 1) {
            const nextRound = currentRound + 1;
            setCurrentRound(nextRound);
            startNewRound(nextRound);
          } else {
            // Level is completed!
            await completeLevel();
          }
        }, 2500);
      } else {
        // Not at the end yet: silently move to next step index, triggering automatic single-play via useEffect
        setCurrentStepIndex(nextStep);
      }
    } else {
      // Incorrect position selected: increment wrongTaps
      playWrongBuzzer();
      setWrongTaps((prev) => prev + 1);
      setRoundHasMistake(true);
      
      // Log the incorrect word transition target
      const incorrectWord = nodes[currentStepIndex + 1]?.word || '';
      if (!missedWords.includes(incorrectWord)) {
        setMissedWords((prev) => [...prev, incorrectWord]);
      }

      setFeedbackStatus('wrong');

      // Show wrong feedback briefly, then return control without auto-replaying audio
      setIsTransitioning(true);
      setTimeout(() => {
        setFeedbackStatus(null);
        setIsTransitioning(false);
      }, 1500);
    }
  };

  const calculateFinalScores = () => {
    // Subtract 2.5% per wrong tap, floor at 0
    const rawAccuracy = Math.max(0, 100 - (wrongTaps * 2.5));

    // Subtract 0.25 points per wrong tap, floor at 0
    const rawScore = Math.max(0, 10 - (wrongTaps * 0.25));

    // Format numbers: drops unnecessary trailing zeros (e.g., 10.0 becomes 10, but 9.75 remains 9.75)
    const accuracyPercentage = Number(rawAccuracy.toFixed(1));
    const decimalScore = Number(rawScore.toFixed(2));

    return { accuracyPercentage, decimalScore };
  };

  const completeLevel = async () => {
    const { accuracyPercentage, decimalScore } = calculateFinalScores();
    // decimalScore is already a Number with trailing zeros stripped (e.g. 10, not 10.0)

    const elapsedSeconds = Math.floor((Date.now() - startTimeRef.current) / 1000);
    const mins = Math.floor(elapsedSeconds / 60);
    const secs = elapsedSeconds % 60;
    const formattedTime = `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
    const gameId = 'sound-trail';

    // 1. Submit telemetry to database FIRST using locally calculated variables
    await submitGameSession({
      progressorId: progressorId || 'demo',
      gameId: 'sound-trail',
      level: levelNum,
      score: decimalScore,
      totalQuestions: totalQuestions,
      accuracy: accuracyPercentage,
      timeTaken: formattedTime
    });

    // Direct result page navigation logs it in session database table
    navigate('/result', {
      state: {
        score: decimalScore,
        decimalScore: decimalScore,
        accuracyPercentage: accuracyPercentage,
        accuracy: accuracyPercentage,
        totalQuestions: totalQuestions,
        total: totalQuestions,
        timeTaken: formattedTime,
        timeElapsed: elapsedSeconds,
        gameId,
        level: levelNum,
        progressorId: progressorId || 'demo',
        missedWords
      }
    });
  };

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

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
              <h3 className="font-bold text-foreground">Sound Trail</h3>
              <p className="text-sm text-muted-foreground">Level {levelStr}</p>
            </div>
          </div>

          <div className="flex items-center gap-6">
            <div className="text-right">
              <p className="text-sm text-muted-foreground font-sans">Time</p>
              <p className="font-medium tabular-nums">{formatTime(timeElapsed)}</p>
            </div>
            <div className="text-right">
              <p className="text-sm text-muted-foreground font-sans">Round</p>
              <p className="font-medium">{currentRound + 1}/{totalQuestions}</p>
            </div>
            <ThemeToggle />
          </div>
        </div>
      </div>

      {/* Progress Bar */}
      <div className="bg-muted h-2 w-full">
        <div
          className="h-full bg-[#FF6347] transition-all duration-300"
          style={{ width: `${(currentRound / totalQuestions) * 100}%` }}
        />
      </div>

      {/* Game Content */}
      <div className="flex-1 max-w-5xl w-full mx-auto px-8 py-8 flex flex-col items-center justify-center">
        {nodes.length === 0 ? (
          <div className="flex flex-col items-center justify-center">
            <div className="animate-spin rounded-full h-12 w-12 border-t-2 border-b-2 border-[#FF6347] mb-4"></div>
            <p className="text-muted-foreground">Generating trail...</p>
          </div>
        ) : (
          <div className="w-full flex flex-col items-center">
            {/* Instruction Banner */}
            <div className="mb-6 text-center">
              <div className="flex items-center justify-center gap-3 mb-2">
                <h2 className="text-2xl md:text-3xl font-extrabold font-google-sans flex items-center gap-2">
                  Follow the Sound Trail!
                </h2>
                <button
                  onClick={() => speakWord("Follow the Sound Trail! Listen to the sound change, and click the position block of the phoneme that changed!", 'question')}
                  className="p-2 rounded-full hover:bg-secondary transition-colors cursor-pointer"
                  aria-label="Speak instruction"
                >
                  <Volume2 className="w-6 h-6 text-muted-foreground hover:text-primary" />
                </button>
              </div>
              <p className="text-muted-foreground max-w-md mx-auto">
                Listen to the sound change, and click the position block of the phoneme that changed!
              </p>
            </div>

            {/* Playback Control Bar */}
            <div className="mb-6 flex gap-4 items-center">
              <button
                onClick={handleReplaySequence}
                disabled={isPlayingSequence || isTransitioning}
                className={`flex items-center gap-2 px-6 py-3 rounded-full font-bold shadow-lg transition-all duration-300 ${
                  isPlayingSequence || isTransitioning
                    ? 'bg-muted text-muted-foreground border border-border cursor-not-allowed opacity-50'
                    : 'bg-[#FF6347] hover:bg-[#FF6347]/90 text-white hover:scale-105 active:scale-95'
                }`}
              >
                <Play className="w-5 h-5 fill-current" />
                Play Step Sound
              </button>

              <div className="px-4 py-2 bg-secondary border border-border rounded-full text-xs font-semibold uppercase tracking-wider text-muted-foreground flex items-center gap-2">
                <span className={`w-2 h-2 rounded-full ${isPlayingSequence ? 'bg-amber-500 animate-pulse' : 'bg-[#FF6347]'}`} />
                {isPlayingSequence ? 'Playing Transition...' : 'Waiting for Click'}
              </div>
            </div>

            {/* Eye Toggle Bar */}
            <div className="flex justify-center mb-6 z-20">
              <button
                onClick={() => setIsTrailRevealed(!isTrailRevealed)}
                className="flex items-center gap-2 px-4 py-2 bg-white dark:bg-card border border-gray-200 dark:border-border rounded-full shadow-sm hover:bg-gray-50 dark:hover:bg-muted transition-all pointer-events-auto cursor-pointer"
              >
                {isTrailRevealed ? (
                  <>
                    <EyeOff size={20} className="text-gray-500 dark:text-gray-400" />
                    <span className="text-sm font-medium text-gray-600 dark:text-gray-300">Hide Words</span>
                  </>
                ) : (
                  <>
                    <Eye size={20} className="text-[#FF6347]" />
                    <span className="text-sm font-medium text-gray-600 dark:text-gray-300">Reveal Words</span>
                  </>
                )}
              </button>
            </div>

            {/* Visual Canvas Board */}
            <div className="w-full max-w-3xl aspect-[1.8/1] bg-card border border-border rounded-[2.5rem] shadow-2xl relative overflow-hidden backdrop-blur-md">
              {/* Background gradient grid glow */}
              <div className="absolute inset-0 bg-[radial-gradient(circle_at_50%_50%,rgba(255,99,71,0.08),transparent_60%)] pointer-events-none" />
              
              {/* SVG Line Connections — z-0 ensures lines render behind all nodes */}
              <svg className="absolute inset-0 w-full h-full pointer-events-none z-0" viewBox="0 0 100 100" preserveAspectRatio="none">
                {/* Background Full Connection Path */}
                {nodes.map((node, idx) => {
                  if (idx === nodes.length - 1) return null;
                  const nextNode = nodes[idx + 1];
                  return (
                    <line
                      key={`bg-line-${idx}`}
                      x1={node.x}
                      y1={node.y}
                      x2={nextNode.x}
                      y2={nextNode.y}
                      stroke="rgba(255, 99, 71, 0.12)"
                      strokeWidth={4.5}
                      strokeLinecap="round"
                      strokeDasharray="6,6"
                    />
                  );
                })}

                {/* Animated Foreground User Trail / Connection Glow */}
                {userSequence.map((nodeIdx, seqIdx) => {
                  if (seqIdx === userSequence.length - 1) return null;
                  const nextNodeIdx = userSequence[seqIdx + 1];
                  const startNode = nodes[nodeIdx];
                  const endNode = nodes[nextNodeIdx];
                  return (
                    <motion.line
                      key={`fg-line-${seqIdx}`}
                      x1={startNode.x}
                      y1={startNode.y}
                      x2={endNode.x}
                      y2={endNode.y}
                      stroke="#FF6347"
                      strokeWidth={5}
                      strokeLinecap="round"
                      className="drop-shadow-[0_0_8px_rgba(255,99,71,0.8)]"
                      initial={{ pathLength: 0 }}
                      animate={{ pathLength: 1 }}
                      transition={{ duration: 0.3 }}
                    />
                  );
                })}
              </svg>

              {/* Trail Interactive Nodes */}
              {nodes.map((node) => {
                const isActive = node.index === currentStepIndex;
                const isHighlighted = highlightNodeIndex === node.index;
                const isReached = userSequence.includes(node.index);
                
                // Base dimensions and layout
                const baseClasses = 'relative z-10 flex flex-col items-center justify-center rounded-full transition-all duration-300 font-google-sans select-none cursor-pointer w-20 h-20 md:w-24 md:h-24 border-[3px]';

                // Determine container styling
                let containerClasses = '';
                if (isActive || isHighlighted) {
                  containerClasses = 'bg-red-500 border-red-500 scale-125 shadow-lg shadow-red-500/50';
                } else if (isReached) {
                  containerClasses = 'bg-card border-red-500 text-red-500 dark:text-red-500';
                } else {
                  containerClasses = 'bg-white border-gray-200 dark:bg-slate-800 dark:border-slate-700 shadow-sm';
                }

                // Reveal logic
                const isRevealed = isTrailRevealed || node.index <= currentStepIndex;
                const nodeLabel = isRevealed ? node.word.toUpperCase() : '???';

                // Adjust font size for long words
                const wordFontClass = node.word.length > 5
                  ? 'text-[10px] md:text-xs'
                  : 'text-sm md:text-base';

                return (
                  <motion.button
                    key={`node-${node.index}`}
                    onClick={() => handleNodeClick(node.index)}
                    style={{
                      position: 'absolute',
                      left: `${node.x}%`,
                      top: `${node.y}%`,
                      transform: 'translate(-50%, -50%)',
                      zIndex: isActive || isHighlighted ? 30 : 10,
                    }}
                    className={`${baseClasses} ${containerClasses}`}
                  >
                    {/* Index Label */}
                    <span className={`text-[10px] uppercase font-bold tracking-wider mb-0.5 ${isActive || isHighlighted ? 'text-red-100' : 'text-gray-400 dark:text-slate-500'}`}>
                      Node {node.index + 1}
                    </span>

                    {/* Word / Masked Label */}
                    <span
                      className={`font-bold ${wordFontClass} tracking-wide uppercase text-center px-1 leading-tight break-words ${
                        isActive || isHighlighted
                          ? 'text-white'
                          : isRevealed
                            ? 'text-slate-800 dark:text-gray-200'
                            : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {nodeLabel}
                    </span>
                  </motion.button>
                );
              })}
            </div>

            {/* Position click plates */}
            <div className="mt-8 flex flex-col items-center">
              <p className="text-xs text-muted-foreground font-semibold uppercase tracking-wider mb-3">
                Which sound changed? Select the position:
              </p>
              <div className="flex gap-4">
                {Array.from({ length: currentLevelConfig.phonemeCount }, (_, i) => i + 1).map((pos) => (
                  <button
                    key={`pos-btn-${pos}`}
                    onClick={() => handlePositionClick(pos)}
                    disabled={isPlayingSequence || isTransitioning}
                    className="w-16 h-16 md:w-20 md:h-20 rounded-[1.5rem] bg-card border-3 border-border hover:border-[#FF6347] hover:bg-[#FF6347]/5 hover:scale-105 active:scale-95 disabled:opacity-40 disabled:scale-100 disabled:cursor-not-allowed text-2xl font-black flex flex-col items-center justify-center transition-all text-foreground cursor-pointer shadow-md gap-1"
                  >
                    <span className="text-[10px] text-muted-foreground uppercase tracking-wider mb-0.5">Pos</span>
                    <span className="flex items-center gap-1.5 justify-center">
                      <span>{pos}</span>
                    </span>
                  </button>
                ))}
              </div>
            </div>

            {/* Guidance status text */}
            <p className="text-sm text-muted-foreground font-sans mt-6">
              {isPlayingSequence
                ? 'Listening to the changes...'
                : `Transition ${currentStepIndex + 1} of ${(currentChain?.words.length || 1) - 1} | Choose the correct position block.`}
            </p>
          </div>
        )}
      </div>

      {/* Footer message / spacing */}
      <div className="pb-8 text-center text-xs text-muted-foreground font-sans">
        Sound Voyage Clinical Suite • Sound Trail Game Engine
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
