import { formatSoundPopQuestionText, getPronunciationCue } from '@/utils/audioUtils';

export interface PhonemeQuestionOption {
  label: string;
  isCorrect: boolean;
  icon?: string;
}

export interface PhonemeQuestion {
  word?: string;       // Used for binary-single, multiple-choice, select-all
  word1?: string;      // Used for binary-dual
  word2?: string;      // Used for binary-dual
  targetSound?: string; // Target sound (e.g. /b/, /k/, /sh/)
  pronunciationCue?: string; // Spoken cue (e.g. Buh, Ka, Sha)
  grapheme?: string;   // Spelling representation (e.g. c, k, c / k / ck)
  exampleWords?: string[]; // Representative words demonstrating the sound
  questionText?: string; // Preformatted concise kid-friendly prompt
  answerOptions?: string[]; // Normalized answer choices
  audioText?: string;  // Text/cue spoken for the audio button
  correctAnswer?: 'yes' | 'no' | string; // Used for binary mechanics or single choice
  correctAnswers?: string[]; // Used for multi-select / Level 7 multi-select
  options?: (PhonemeQuestionOption | string)[]; // Used for multiple-choice / select-all / multi-select
  correctPosition?: string | string[]; // Used for multi-position validation
  position?: string | string[]; // Used for multi-position validation
}

export interface PhonemeLevel {
  level: number;
  targetSound: string;
  mechanic: 'binary-single' | 'binary-dual' | 'multiple-choice' | 'select-all' | 'multi-select' | 'position';
  instruction: string;
  questions: PhonemeQuestion[];
}

export const soundPopLevel3Data = [
  { targetSound: '/k/', pronunciationCue: 'Ka', grapheme: 'c', options: ['cat', 'balloon', 'ship', 'table'], correctAnswer: 'cat' },
  { targetSound: '/m/', options: ['clock', 'dog', 'map', 'cake'], correctAnswer: 'map' },
  { targetSound: '/f/', options: ['dance', 'rabbit', 'milk', 'fish'], correctAnswer: 'fish' },
  { targetSound: '/d/', options: ['doll', 'man', 'sun', 'apple'], correctAnswer: 'doll' },
  { targetSound: '/b/', options: ['gate', 'bat', 'tree', 'paint'], correctAnswer: 'bat' },
  { targetSound: '/r/', options: ['red', 'fox', 'lion', 'sun'], correctAnswer: 'red' },
  { targetSound: '/w/', options: ['door', 'table', 'window', 'cat'], correctAnswer: 'window' },
  { targetSound: '/n/', options: ['gift', 'swim', 'hat', 'nest'], correctAnswer: 'nest' },
  { targetSound: '/p/', options: ['rose', 'penguin', 'carrot', 'ball'], correctAnswer: 'penguin' },
  { targetSound: '/t/', options: ['tap', 'man', 'shop', 'sea'], correctAnswer: 'tap' },
  { targetSound: '/h/', options: ['fan', 'hat', 'clock', 'pin'], correctAnswer: 'hat' },
  { targetSound: '/g/', options: ['banana', 'apple', 'cherry', 'grapes'], correctAnswer: 'grapes' },
  { targetSound: '/l/', options: ['key', 'leaf', 'stone', 'ink'], correctAnswer: 'leaf' },
  { targetSound: '/a/', pronunciationCue: 'Aa', options: ['ship', 'mom', 'ant', 'pink'], correctAnswer: 'ant' },
  { targetSound: '/z/', options: ['tub', 'grass', 'frog', 'zebra'], correctAnswer: 'zebra' },
  { targetSound: '/s/', options: ['sock', 'glove', 'tie', 'ring'], correctAnswer: 'sock' },
  { targetSound: '/b/', options: ['cap', 'king', 'diamond', 'bucket'], correctAnswer: 'bucket' },
  { targetSound: '/k/', pronunciationCue: 'Ka', grapheme: 'c', options: ['one', 'dolphin', 'finger', 'cot'], correctAnswer: 'cot' },
  { targetSound: '/r/', options: ['lock', 'key', 'rock', 'desk'], correctAnswer: 'rock' },
  { targetSound: '/f/', options: ['feet', 'chips', 'clock', 'cake'], correctAnswer: 'feet' }
];

export const soundPopLevel5Data = [
  { targetSound: '/ch/', options: ['tease', 'beach', 'button', 'camel'], correctAnswer: 'beach' },
  { targetSound: '/w/', options: ['apron', 'monkey', 'water', 'balloon'], correctAnswer: 'water' },
  { targetSound: '/sp/', options: ['crisp', 'winter', 'afternoon', 'behind'], correctAnswer: 'crisp' },
  { targetSound: '/t/', options: ['drink', 'pale', 'wipe', 'battle'], correctAnswer: 'battle' },
  { targetSound: '/f/', options: ['dress', 'meter', 'life', 'again'], correctAnswer: 'life' },
  { targetSound: '/sh/', options: ['same', 'safe', 'shape', 'sand'], correctAnswer: 'shape' },
  { targetSound: '/th/', options: ['tape', 'bath', 'sent', 'task'], correctAnswer: 'bath' },
  { targetSound: '/ae/', pronunciationCue: 'Ae', options: ['Map', 'bake', 'boat', 'allow'], correctAnswer: 'Map' },
  { targetSound: '/i/', options: ['ink', 'pet', 'bell', 'sheep'], correctAnswer: 'ink' },
  { targetSound: '/k/', pronunciationCue: 'Ka', grapheme: 'k', options: ['near', 'mango', 'same', 'ask'], correctAnswer: 'ask' },
  { targetSound: '/l/', options: ['break', 'band', 'ball', 'take'], correctAnswer: 'ball' },
  { targetSound: '/n/', options: ['Bend', 'belt', 'cattle', 'free'], correctAnswer: 'Bend' },
  { targetSound: '/m/', options: ['after', 'white', 'batter', 'lemon'], correctAnswer: 'lemon' },
  { targetSound: '/r/', options: ['dress', 'post', 'mail', 'basket'], correctAnswer: 'dress' },
  { targetSound: '/g/', options: ['frill', 'noise', 'again', 'sand'], correctAnswer: 'again' },
  { targetSound: '/h/', options: ['utter', 'happy', 'shade', 'bunk'], correctAnswer: 'happy' },
  { targetSound: '/o/', options: ['fig', 'mop', 'shoe', 'book'], correctAnswer: 'mop' },
  { targetSound: '/u/', options: ['bun', 'sleep', 'mat', 'doubt'], correctAnswer: 'bun' },
  { targetSound: '/p/', options: ['take', 'make', 'bark', 'shape'], correctAnswer: 'shape' },
  { targetSound: '/a/', pronunciationCue: 'Aa', options: ['air', 'ate', 'fame', 'ant'], correctAnswer: 'ant' }
];

export const soundPopLevel6Data = [
  { targetSound: '/k/', pronunciationCue: 'Ka', grapheme: 'c / k / ck', options: ['brick', 'sand', 'back', 'cake'], correctAnswers: ['brick', 'back', 'cake'] },
  { targetSound: '/ch/', options: ['church', 'disc', 'damp', 'bench'], correctAnswers: ['church', 'bench'] },
  { targetSound: '/tr/', options: ['arrow', 'brick', 'truck', 'ring'], correctAnswers: ['truck'] },
  { targetSound: '/th/', options: ['bring', 'bite', 'think', 'birth'], correctAnswers: ['think', 'birth'] },
  { targetSound: '/cl/', options: ['cake', 'card', 'cling', 'blank'], correctAnswers: ['cling'] },
  { targetSound: '/pr/', options: ['drive', 'prince', 'pray', 'fry'], correctAnswers: ['prince', 'pray'] },
  { targetSound: '/fl/', options: ['fry', 'fix', 'fly', 'flood'], correctAnswers: ['fly', 'flood'] },
  { targetSound: '/bl/', options: ['blood', 'blink', 'bottle', 'book'], correctAnswers: ['blood', 'blink'] },
  { targetSound: '/sw/', options: ['west', 'swing', 'brush', 'last'], correctAnswers: ['swing'] },
  { targetSound: '/ee/', options: ['heat', 'belt', 'seat', 'meet'], correctAnswers: ['heat', 'seat', 'meet'] },
  { targetSound: '/fi/', options: ['stiff', 'fish', 'half', 'film'], correctAnswers: ['fish', 'film'] },
  { targetSound: '/pl/', options: ['clap', 'play', 'plant', 'flat'], correctAnswers: ['play', 'plant'] },
  { targetSound: '/cr/', options: ['bench', 'crayon', 'crack', 'brick'], correctAnswers: ['crayon', 'crack'] }
];

export const soundPopLevel7Data = [
  { targetSound: '/k/', options: ['car', 'jacket', 'girl', 'desk'], correctAnswer: 'desk' },
  { targetSound: '/m/', options: ['milk', 'drum', 'hand', 'sea'], correctAnswer: 'drum' },
  { targetSound: '/ee/', options: ['bee', 'seal', 'eel', 'fire'], correctAnswer: 'bee' },
  { targetSound: '/p/', options: ['desk', 'climb', 'lamp', 'lamb'], correctAnswer: 'lamp' },
  { targetSound: '/sh/', options: ['dish', 'wall', 'feel', 'hut'], correctAnswer: 'dish' },
  { targetSound: '/d/', options: ['desk', 'feet', 'sand', 'beach'], correctAnswer: 'sand' },
  { targetSound: '/r/', options: ['card', 'run', 'mirror', 'gold'], correctAnswer: 'mirror' },
  { targetSound: '/t/', options: ['teach', 'belt', 'park', 'tap'], correctAnswer: 'belt' },
  { targetSound: '/s/', options: ['school', 'horse', 'mouth', 'neck'], correctAnswer: 'horse' },
  { targetSound: '/ee/', options: ['monkey', 'ink', 'fish', 'bill'], correctAnswer: 'monkey' },
  { targetSound: '/n/', options: ['bin', 'lake', 'night', 'sea'], correctAnswer: 'bin' },
  { targetSound: '/g/', pronunciationCue: 'Gah', grapheme: 'g', options: ['hand', 'fig', 'bark', 'glass'], correctAnswer: 'fig' },
  { targetSound: '/n/', options: ['green', 'blue', 'red', 'black'], correctAnswer: 'green' },
  { targetSound: '/b/', options: ['book', 'cab', 'plum', 'brick'], correctAnswer: 'cab' },
  { targetSound: '/d/', options: ['black', 'desk', 'hand', 'dog'], correctAnswer: 'hand' },
  { targetSound: '/l/', options: ['blink', 'leg', 'land', 'hill'], correctAnswer: 'hill' },
  { targetSound: '/f/', options: ['leaf', 'fly', 'sun', 'film'], correctAnswer: 'leaf' },
  { targetSound: '/k/', options: ['kid', 'truck', 'cape', 'cry'], correctAnswer: 'truck' },
  { targetSound: '/m/', options: ['hug', 'hut', 'cup', 'mum'], correctAnswer: 'mum' },
  { targetSound: '/t/', options: ['teeth', 'bat', 'train', 'kettle'], correctAnswer: 'bat' }
];

export const soundPopLevel8Data = [
  { targetSound: 'short /ae/', word: 'Cap', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Bun', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Rat', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Spot', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Cub', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Hat', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Rag', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Silk', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Rack', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Pack', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Talk', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Damp', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Car', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Rich', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Bus', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Rest', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Dog', correctAnswer: 'NO' },
  { targetSound: 'short /ae/', word: 'Mat', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Bat', correctAnswer: 'YES' },
  { targetSound: 'short /ae/', word: 'Shape', correctAnswer: 'NO' }
];

export const soundPopLevel9Data = [
  { targetSound: '/sh/', word: 'Rush', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Share', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Sweet', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Flip', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Floor', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Smoke', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Moon', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Must', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'March', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Minus', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Brick', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Shape', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Mist', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Shoot', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Shame', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Dress', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Maths', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Nest', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Charm', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Think', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Brand', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Dish', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Rinse', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Shy', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Dance', correctAnswer: 'no' },
  { targetSound: '/sh/', word: 'Sheet', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Sheep', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Mesh', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Crush', correctAnswer: 'yes' },
  { targetSound: '/sh/', word: 'Down', correctAnswer: 'no' }
];

export const soundPopLevel10Data = [
  { targetSound: '/n/', word: 'Breath', correctAnswer: 'no' },
  { targetSound: '/n/', word: 'Mint', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Bin', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Neck', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Under', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Count', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Need', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Mount', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Pound', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Pantry', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Candle', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Weekend', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Amount', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Window', correctAnswer: 'yes' },
  { targetSound: '/n/', word: 'Compound', correctAnswer: 'yes' }
];


const rawSoundPopData: PhonemeLevel[] = [
  {
    level: 1,
    targetSound: '/b/',
    mechanic: 'binary-single',
    instruction: 'Does the word have the /b/ sound?',
    questions: [
      { word: 'Dress', correctAnswer: 'no' },
      { word: 'Banana', correctAnswer: 'yes' },
      { word: 'Brush', correctAnswer: 'yes' },
      { word: 'Bank', correctAnswer: 'yes' },
      { word: 'Fall', correctAnswer: 'no' },
      { word: 'Drink', correctAnswer: 'no' },
      { word: 'Jam', correctAnswer: 'no' },
      { word: 'Coffee', correctAnswer: 'no' },
      { word: 'Log', correctAnswer: 'no' },
      { word: 'Hut', correctAnswer: 'no' },
      { word: 'Brown', correctAnswer: 'yes' },
      { word: 'Mother', correctAnswer: 'no' },
      { word: 'Rabbit', correctAnswer: 'yes' },
      { word: 'Dog', correctAnswer: 'no' },
      { word: 'Dress', correctAnswer: 'no' },
      { word: 'Card', correctAnswer: 'no' },
      { word: 'About', correctAnswer: 'yes' },
      { word: 'Shop', correctAnswer: 'no' },
      { word: 'Shower', correctAnswer: 'no' }
    ]
  },
  {
    level: 2,
    targetSound: '/b/',
    mechanic: 'binary-dual',
    instruction: 'Do both words have the /b/ sound?',
    questions: [
      { word1: 'Flag', word2: 'Open', correctAnswer: 'no' },
      { word1: 'Bread', word2: 'Bun', correctAnswer: 'yes' },
      { word1: 'Truck', word2: 'King', correctAnswer: 'no' },
      { word1: 'Money', word2: 'Desk', correctAnswer: 'no' },
      { word1: 'Big', word2: 'Band', correctAnswer: 'yes' },
      { word1: 'About', word2: 'Bring', correctAnswer: 'yes' },
      { word1: 'Fast', word2: 'Spill', correctAnswer: 'no' },
      { word1: 'Touch', word2: 'Fresh', correctAnswer: 'no' },
      { word1: 'Table', word2: 'Basket', correctAnswer: 'yes' },
      { word1: 'Water', word2: 'House', correctAnswer: 'no' },
      { word1: 'Tomato', word2: 'Coconut', correctAnswer: 'no' },
      { word1: 'Rub', word2: 'Beetroot', correctAnswer: 'yes' },
      { word1: 'Pant', word2: 'Needle', correctAnswer: 'no' },
      { word1: 'Bag', word2: 'Habit', correctAnswer: 'yes' },
      { word1: 'Tank', word2: 'Tall', correctAnswer: 'no' },
      { word1: 'Push', word2: 'Pink', correctAnswer: 'no' },
      { word1: 'Potato', word2: 'Purple', correctAnswer: 'no' },
      { word1: 'Ask', word2: 'Sky', correctAnswer: 'no' },
      { word1: 'Rob', word2: 'Break', correctAnswer: 'yes' },
      { word1: 'Bush', word2: 'Brush', correctAnswer: 'yes' }
    ]
  },
  {
    level: 3,
    targetSound: 'varies',
    mechanic: 'multiple-choice',
    instruction: 'Select the picture with the /{sound}/ sound.',
    questions: soundPopLevel3Data as any[]
  },
  {
    level: 4,
    targetSound: 'varies',
    mechanic: 'select-all',
    instruction: 'Select all the pictures that have the /{sound}/ sound.',
    questions: [
      {
        targetSound: '/f/',
        options: [
          { label: 'leaf', isCorrect: true, icon: 'Leaf' },
          { label: 'brush', isCorrect: false, icon: 'Paintbrush' },
          { label: 'fan', isCorrect: true, icon: 'Wind' },
          { label: 'flag', isCorrect: true, icon: 'Flag' }
        ]
      },
      {
        targetSound: '/b/',
        options: [
          { label: 'rabbit', isCorrect: true, icon: 'Rabbit' },
          { label: 'bell', isCorrect: true, icon: 'Bell' },
          { label: 'hand', isCorrect: false, icon: 'Hand' },
          { label: 'milk', isCorrect: false, icon: 'Milk' }
        ]
      },
      {
        targetSound: '/r/',
        options: [
          { label: 'button', isCorrect: false, icon: 'CircleDot' },
          { label: 'rock', isCorrect: true, icon: 'Gem' },
          { label: 'pant', isCorrect: false, icon: 'Shirt' },
          { label: 'glass', isCorrect: false, icon: 'CupSoda' }
        ]
      },
      {
        targetSound: '/k/',
        options: [
          { label: 'milk', isCorrect: true, icon: 'Milk' },
          { label: 'gang', isCorrect: false, icon: 'Users' },
          { label: 'pink', isCorrect: true, icon: 'Palette' },
          { label: 'pot', isCorrect: false, icon: 'Soup' }
        ]
      },
      {
        targetSound: '/n/',
        options: [
          { label: 'rose', isCorrect: false, icon: 'Flower' },
          { label: 'hat', isCorrect: false, icon: 'Crown' },
          { label: 'rat', isCorrect: false, icon: 'Bug' },
          { label: 'nose', isCorrect: true, icon: 'Smile' }
        ]
      },
      {
        targetSound: '/m/',
        options: [
          { label: 'bun', isCorrect: false, icon: 'Cookie' },
          { label: 'arm', isCorrect: true, icon: 'Hand' },
          { label: 'mat', isCorrect: true, icon: 'Square' },
          { label: 'mouse', isCorrect: true, icon: 'Mouse' }
        ]
      },
      {
        targetSound: '/d/',
        options: [
          { label: 'desk', isCorrect: true, icon: 'Monitor' },
          { label: 'card', isCorrect: true, icon: 'CreditCard' },
          { label: 'wind', isCorrect: true, icon: 'Wind' },
          { label: 'sun', isCorrect: false, icon: 'Sun' }
        ]
      },
      {
        targetSound: '/l/',
        options: [
          { label: 'fox', isCorrect: false, icon: 'Cat' },
          { label: 'lion', isCorrect: true, icon: 'Smile' },
          { label: 'flag', isCorrect: true, icon: 'Flag' },
          { label: 'cot', isCorrect: false, icon: 'Bed' }
        ]
      },
      {
        targetSound: '/w/',
        options: [
          { label: 'chalk', isCorrect: false, icon: 'PenTool' },
          { label: 'fish', isCorrect: false, icon: 'Fish' },
          { label: 'shoe', isCorrect: false, icon: 'Footprints' },
          { label: 'water', isCorrect: true, icon: 'Waves' }
        ]
      },
      {
        targetSound: '/t/',
        options: [
          { label: 'tent', isCorrect: true, icon: 'Tent' },
          { label: 'out', isCorrect: true, icon: 'LogOut' },
          { label: 'sleep', isCorrect: false, icon: 'Moon' },
          { label: 'hop', isCorrect: false, icon: 'Activity' }
        ]
      },
      {
        targetSound: '/p/',
        options: [
          { label: 'corn', isCorrect: false, icon: 'ChefHat' },
          { label: 'pan', isCorrect: true, icon: 'Container' },
          { label: 'ship', isCorrect: true, icon: 'Ship' },
          { label: 'tap', isCorrect: true, icon: 'Droplet' }
        ]
      },
      {
        targetSound: '/s/',
        options: [
          { label: 'ant', isCorrect: false, icon: 'Bug' },
          { label: 'band', isCorrect: false, icon: 'Music' },
          { label: 'mouse', isCorrect: true, icon: 'Mouse' },
          { label: 'sand', isCorrect: true, icon: 'Waves' }
        ]
      },
      {
        targetSound: '/h/',
        options: [
          { label: 'house', isCorrect: true, icon: 'Home' },
          { label: 'bird', isCorrect: false, icon: 'Bird' },
          { label: 'sing', isCorrect: false, icon: 'Mic' },
          { label: 'hand', isCorrect: true, icon: 'Hand' }
        ]
      },
      {
        targetSound: '/sh/',
        options: [
          { label: 'fire', isCorrect: false, icon: 'Flame' },
          { label: 'dish', isCorrect: true, icon: 'Disc' },
          { label: 'shop', isCorrect: true, icon: 'Store' },
          { label: 'fan', isCorrect: false, icon: 'Wind' },
          { label: 'doll', isCorrect: false, icon: 'Smile' }
        ]
      },
      {
        targetSound: '/th/',
        options: [
          { label: 'bin', isCorrect: false, icon: 'Trash2' },
          { label: 'tank', isCorrect: false, icon: 'Container' },
          { label: 'dust', isCorrect: false, icon: 'Wind' },
          { label: 'moth', isCorrect: true, icon: 'Bug' }
        ]
      },
      {
        targetSound: '/b/',
        options: [
          { label: 'blue', isCorrect: true, icon: 'Palette' },
          { label: 'sand', isCorrect: false, icon: 'Waves' },
          { label: 'cab', isCorrect: true, icon: 'Car' },
          { label: 'bread', isCorrect: true, icon: 'Cookie' }
        ]
      },
      {
        targetSound: '/l/',
        options: [
          { label: 'girl', isCorrect: true, icon: 'User' },
          { label: 'milk', isCorrect: true, icon: 'Milk' },
          { label: 'sing', isCorrect: false, icon: 'Mic' },
          { label: 'ask', isCorrect: false, icon: 'HelpCircle' }
        ]
      },
      {
        targetSound: '/o/',
        options: [
          { label: 'hot', isCorrect: true, icon: 'Flame' },
          { label: 'boat', isCorrect: false, icon: 'Ship' },
          { label: 'cry', isCorrect: false, icon: 'Frown' },
          { label: 'stop', isCorrect: true, icon: 'Octagon' }
        ]
      },
      {
        targetSound: '/d/',
        options: [
          { label: 'sad', isCorrect: true, icon: 'Frown' },
          { label: 'doll', isCorrect: true, icon: 'Smile' },
          { label: 'dance', isCorrect: true, icon: 'Music' },
          { label: 'mark', isCorrect: false, icon: 'Check' }
        ]
      },
      {
        targetSound: '/r/',
        options: [
          { label: 'book', isCorrect: false, icon: 'BookOpen' },
          { label: 'red', isCorrect: true, icon: 'Palette' },
          { label: 'green', isCorrect: true, icon: 'Palette' },
          { label: 'cow', isCorrect: false, icon: 'Smile' }
        ]
      }
    ]
  },
  {
    level: 5,
    targetSound: 'varies',
    mechanic: 'multiple-choice',
    instruction: 'Select the word with the /{sound}/ sound.',
    questions: soundPopLevel5Data as any[]
  },
  {
    level: 6,
    targetSound: 'varies',
    mechanic: 'select-all',
    instruction: 'Select all the words that contain the target sound',
    questions: soundPopLevel6Data as any[]
  },
  {
    level: 7,
    targetSound: 'varies',
    mechanic: 'multiple-choice',
    instruction: 'Select the word that ends with the target sound',
    questions: soundPopLevel7Data as any[]
  },
  {
    level: 8,
    targetSound: '/ae/',
    mechanic: 'binary-single',
    instruction: "Does this word contain the 'ae' sound?",
    questions: soundPopLevel8Data as any[]
  },
  {
    level: 9,
    targetSound: '/sh/',
    mechanic: 'binary-single',
    instruction: "Does this word contain the 'sha' sound?",
    questions: soundPopLevel9Data as any[]
  },
  {
    level: 10,
    targetSound: 'varies',
    mechanic: 'binary-single',
    instruction: 'Read the word. Does it contain the target sound?',
    questions: soundPopLevel10Data as any[]
  }
];

function deriveExampleWords(q: PhonemeQuestion): string[] {
  if (q.exampleWords && q.exampleWords.length > 0) return q.exampleWords;
  if (q.correctAnswers && q.correctAnswers.length > 0) return q.correctAnswers;
  if (q.options && q.options.length > 0) {
    const correctFromOptions = q.options
      .filter((opt): opt is PhonemeQuestionOption => typeof opt !== 'string' && opt.isCorrect)
      .map((opt) => opt.label);
    if (correctFromOptions.length > 0) return correctFromOptions;
  }
  if (q.correctAnswer && q.correctAnswer !== 'yes' && q.correctAnswer !== 'no' && q.correctAnswer !== 'YES' && q.correctAnswer !== 'NO') {
    return [q.correctAnswer];
  }
  if (q.word) return [q.word];
  const pair = [q.word1, q.word2].filter((w): w is string => Boolean(w));
  return pair;
}

function deriveAnswerOptions(level: PhonemeLevel, q: PhonemeQuestion): string[] {
  if (q.answerOptions && q.answerOptions.length > 0) return q.answerOptions;
  if (q.options && q.options.length > 0) {
    return q.options.map((opt) => (typeof opt === 'string' ? opt : opt.label));
  }
  if (level.mechanic === 'binary-single' || level.mechanic === 'binary-dual') {
    return ['YES', 'NO'];
  }
  return [];
}

function normalizeTargetSound(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === 'short /ae/') return '/ae/';
  if (trimmed === 'hard /g/') return '/g/';
  return trimmed;
}

export const soundPopData: PhonemeLevel[] = rawSoundPopData.map((level) => {
  const levelCue =
    level.targetSound && level.targetSound !== 'varies'
      ? getPronunciationCue(level.targetSound)
      : undefined;

  const instruction =
    levelCue !== undefined
      ? formatSoundPopQuestionText(level.level, { pronunciationCue: levelCue, targetSound: level.targetSound }, level.targetSound)
      : level.instruction;

  return {
    ...level,
    instruction,
    questions: level.questions.map((q) => {
      const resolvedTargetSound = normalizeTargetSound(q.targetSound || level.targetSound);
      const wordContext =
        q.word ||
        (typeof q.correctAnswer === 'string' &&
        !['yes', 'no'].includes(q.correctAnswer.trim().toLowerCase())
          ? q.correctAnswer
          : undefined);
      const pronunciationCue = q.pronunciationCue || getPronunciationCue(resolvedTargetSound, wordContext);
      const grapheme = q.grapheme || resolvedTargetSound.replace(/\//g, '');
      const exampleWords = deriveExampleWords(q);
      const answerOptions = deriveAnswerOptions(level, q);
      const questionText = q.questionText || formatSoundPopQuestionText(level.level, { pronunciationCue, targetSound: resolvedTargetSound, word: q.word, correctAnswer: q.correctAnswer }, resolvedTargetSound);
      const audioText = q.audioText || (level.mechanic === 'binary-single' ? (q.word || pronunciationCue) : pronunciationCue);

      return {
        ...q,
        targetSound: resolvedTargetSound,
        pronunciationCue,
        grapheme,
        exampleWords,
        questionText,
        answerOptions,
        audioText,
      };
    }),
  };
});
