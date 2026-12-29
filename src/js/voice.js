/*
 * WillDo — Voice Dictation Helper (Web Speech API, Zero Dependencies)
 */

const ERROR_MESSAGES = {
  'not-allowed': 'Mikrofon izni verilmedi. Tarayıcı veya cihaz ayarlarından izin verin.',
  'service-not-allowed': 'Ses tanıma servisine erişim engellendi.',
  'no-speech': 'Ses algılanamadı. Lütfen tekrar konuşmayı deneyin.',
  network: 'Ses tanıma için internet bağlantısı gerekiyor.',
  'audio-capture': 'Kullanılabilir bir mikrofon bulunamadı.',
  language_not_supported: 'Seçili dil ses tanıma için desteklenmiyor.',
  'language-not-supported': 'Seçili dil ses tanıma için desteklenmiyor.',
};

function getSpeechCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

/**
 * Returns true if the browser/WebView exposes Web Speech API recognition.
 */
export function isVoiceSupported() {
  return Boolean(getSpeechCtor());
}

/**
 * Creates a Turkish-ready voice dictation controller.
 * @param {{
 *   lang?: string,
 *   onInterim?: (text: string) => void,
 *   onFinal?: (text: string) => void,
 *   onStateChange?: (listening: boolean) => void,
 *   onError?: (message: string) => void,
 * }} options
 * @returns {{ start: () => boolean, stop: () => void, isListening: () => boolean }}
 */
export function createVoiceDictation({
  lang = 'tr-TR',
  onInterim,
  onFinal,
  onStateChange,
  onError,
} = {}) {
  let recognition = null;
  let listening = false;
  let manuallyStopped = false;

  const setListening = (next) => {
    if (listening === next) return;
    listening = next;
    onStateChange?.(listening);
  };

  const stop = () => {
    manuallyStopped = true;
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // ignore stop errors when already inactive
      }
    }
    setListening(false);
  };

  const start = () => {
    const SpeechCtor = getSpeechCtor();
    if (!SpeechCtor) {
      onError?.('Bu tarayıcıda sesli görev ekleme desteklenmiyor.');
      return false;
    }

    if (listening) {
      stop();
      return false;
    }

    manuallyStopped = false;
    let instance;
    try {
      instance = new SpeechCtor();
    } catch {
      onError?.('Ses tanıma başlatılamadı.');
      return false;
    }

    instance.lang = lang;
    instance.continuous = false;
    instance.interimResults = true;
    instance.maxAlternatives = 1;

    instance.onstart = () => {
      setListening(true);
    };

    instance.onresult = (event) => {
      let interimText = '';
      let finalText = '';
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript ?? '';
        if (result?.isFinal) finalText += transcript;
        else interimText += transcript;
      }
      const trimmedInterim = interimText.trim();
      const trimmedFinal = finalText.trim();
      if (trimmedInterim) onInterim?.(trimmedInterim);
      if (trimmedFinal) onFinal?.(trimmedFinal);
    };

    instance.onerror = (event) => {
      const code = event?.error || '';
      if (code === 'aborted' && manuallyStopped) {
        setListening(false);
        return;
      }
      const message = ERROR_MESSAGES[code] ?? 'Ses tanıma sırasında bir hata oluştu.';
      setListening(false);
      onError?.(message);
    };

    instance.onend = () => {
      if (recognition === instance) {
        recognition = null;
      }
      setListening(false);
    };

    recognition = instance;
    try {
      instance.start();
      return true;
    } catch {
      recognition = null;
      setListening(false);
      onError?.('Ses tanıma başlatılamadı. Lütfen tekrar deneyin.');
      return false;
    }
  };

  return {
    start,
    stop,
    isListening: () => listening,
  };
}
