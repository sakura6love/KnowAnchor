package com.knowanchor.app;

import android.Manifest;
import android.media.AudioFormat;
import android.media.AudioRecord;
import android.media.MediaRecorder;
import android.os.Handler;
import android.os.Looper;
import android.os.Process;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.StandardCharsets;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/**
 * 知锚原生连续采集：AudioRecord 16kHz 单声道 PCM，不依赖 WebView getUserMedia/MediaRecorder。
 *
 * - 采集在独立音频线程连续进行；JS 忙或桥接拥堵时不会停录。
 * - 每 20ms 计算真实 RMS/dBFS，60ms 节流向前端发 level 事件驱动波形。
 * - 本地能量 VAD：停顿 >=450ms 且分块 >=2500ms 切句；短句停顿 >=900ms 提前收句；
 *   连续说话到 6000ms 强制切分；切出的 16-bit PCM 加 WAV 头后发 chunk 事件。
 * - 切句不在录音线程做网络，前端收到分块后先落 IndexedDB 再上传，断网不丢。
 */
@CapacitorPlugin(
        name = "LiveAudio",
        permissions = {
                @Permission(alias = "microphone", strings = {Manifest.permission.RECORD_AUDIO})
        }
)
public class LiveAudioPlugin extends Plugin {

    private static final int SAMPLE_RATE = 16000;
    private static final int FRAME_MS = 20;
    private static final int FRAME_SAMPLES = SAMPLE_RATE * FRAME_MS / 1000; // 320
    private static final int PRE_ROLL_FRAMES = 12; // 240ms 前置缓冲，避免切掉首音
    private static final int SILENCE_END_MS = 450;
    private static final int MIN_SEGMENT_MS = 2500;
    private static final int MAX_SEGMENT_MS = 6000;
    private static final int SHORT_IDLE_MS = 900;
    private static final int HARD_SHORT_IDLE_MS = 2500;
    private static final int LEVEL_INTERVAL_MS = 60;

    private final Handler main = new Handler(Looper.getMainLooper());
    private volatile boolean running = false;
    private Thread worker;
    private AudioRecord record;
    private int seq = 0;
    private long runStartedAt = 0;

    @PluginMethod
    public void checkPermission(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", granted());
        call.resolve(ret);
    }

    @PluginMethod
    public void requestPermission(PluginCall call) {
        if (granted()) {
            JSObject ret = new JSObject();
            ret.put("granted", true);
            call.resolve(ret);
            return;
        }
        requestPermissionForAlias("microphone", call, "microphonePermissionCallback");
    }

    @PermissionCallback
    private void microphonePermissionCallback(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("granted", granted());
        call.resolve(ret);
    }

    private boolean granted() {
        return getPermissionState("microphone") == PermissionState.GRANTED;
    }

    @PluginMethod
    public void start(PluginCall call) {
        if (!granted()) {
            call.reject("需要麦克风权限", "MIC_PERMISSION_REQUIRED");
            return;
        }
        synchronized (this) {
            if (running) {
                resolveStarted(call);
                return;
            }
            AudioRecord rec = null;
            try {
                int minBuf = AudioRecord.getMinBufferSize(SAMPLE_RATE, AudioFormat.CHANNEL_IN_MONO,
                        AudioFormat.ENCODING_PCM_16BIT);
                int bufSize = Math.max(minBuf * 2, SAMPLE_RATE * 2 / 5); // 约 200ms
                AudioFormat format = new AudioFormat.Builder()
                        .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                        .setSampleRate(SAMPLE_RATE)
                        .setChannelMask(AudioFormat.CHANNEL_IN_MONO)
                        .build();
                rec = new AudioRecord.Builder()
                        .setAudioSource(MediaRecorder.AudioSource.VOICE_RECOGNITION)
                        .setAudioFormat(format)
                        .setBufferSizeInBytes(bufSize)
                        .build();
                if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                    rec.release();
                    rec = new AudioRecord(MediaRecorder.AudioSource.MIC, SAMPLE_RATE,
                            AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, bufSize);
                }
                if (rec.getState() != AudioRecord.STATE_INITIALIZED) {
                    rec.release();
                    call.reject("麦克风初始化失败，请检查是否被其他应用占用", "AUDIO_INIT_FAILED");
                    return;
                }
                record = rec;
                seq = 0;
                running = true;
                runStartedAt = System.currentTimeMillis();
                try {
                    record.startRecording();
                } catch (Exception exc) {
                    running = false;
                    record = null;
                    try { rec.release(); } catch (Exception ignored) { }
                    call.reject("无法开始录音：" + exc.getMessage(), "AUDIO_START_FAILED");
                    return;
                }
                worker = new Thread(this::captureLoop, "knowanchor-live-audio");
                worker.start();
                resolveStarted(call);
            } catch (Exception exc) {
                running = false;
                if (rec != null) {
                    try { rec.release(); } catch (Exception ignored) { }
                }
                record = null;
                call.reject("无法开始录音：" + exc.getMessage(), "AUDIO_START_FAILED");
            }
        }
    }

    private void resolveStarted(PluginCall call) {
        JSObject ret = new JSObject();
        ret.put("sampleRate", SAMPLE_RATE);
        ret.put("minSegmentMs", MIN_SEGMENT_MS);
        ret.put("maxSegmentMs", MAX_SEGMENT_MS);
        ret.put("silenceMs", SILENCE_END_MS);
        call.resolve(ret);
    }

    @PluginMethod
    public void stop(PluginCall call) {
        Thread t = worker;
        running = false;
        if (t != null && t.isAlive()) {
            try {
                t.join(1500);
            } catch (InterruptedException exc) {
                Thread.currentThread().interrupt();
            }
        }
        // 放到主线程解析：确保 worker 已 post 的最后一个 chunk、state 先于 stop() 返回。
        main.post(() -> {
            JSObject ret = new JSObject();
            ret.put("stopped", true);
            call.resolve(ret);
        });
    }

    private void stopInternal(String reason) {
        if (!running) {
            return;
        }
        running = false;
        final Thread t = worker;
        worker = null;
        new Thread(() -> {
            if (t != null) {
                try {
                    t.join(1500);
                } catch (InterruptedException ignored) {
                    Thread.currentThread().interrupt();
                }
            }
            main.post(() -> {
                JSObject ret = new JSObject();
                ret.put("recording", false);
                ret.put("reason", reason);
                notifyListeners("state", ret);
            });
        }, "knowanchor-live-stop").start();
    }

    @Override
    protected void handleOnPause() {
        super.handleOnPause();
        // 退到后台时系统会切断普通麦克风采集；先收掉当前分句并通知前端，不静默丢尾音。
        stopInternal("app_paused");
    }

    @Override
    protected void handleOnDestroy() {
        stopInternal("app_destroyed");
        super.handleOnDestroy();
    }

    private void captureLoop() {
        Process.setThreadPriority(Process.THREAD_PRIORITY_URGENT_AUDIO);
        AudioRecord rec = record;
        if (rec == null) {
            return;
        }
        short[] buffer = new short[FRAME_SAMPLES];
        ArrayDeque<short[]> preRoll = new ArrayDeque<>();
        List<short[]> seg = new ArrayList<>();
        int segSamples = 0;
        boolean inSeg = false;
        long totalSamples = 0;
        long lastVoiceTotal = 0;
        long lastLevelAt = 0;
        double noiseFloor = -55.0;
        int voicedRun = 0;
        boolean failed = false;

        try {
            while (running) {
                int n = rec.read(buffer, 0, buffer.length, AudioRecord.READ_BLOCKING);
                if (n <= 0) {
                    if (n == AudioRecord.ERROR_INVALID_OPERATION || n == AudioRecord.ERROR_BAD_VALUE
                            || n == AudioRecord.ERROR_DEAD_OBJECT) {
                        failed = true;
                        break;
                    }
                    continue;
                }
                short[] frame = new short[n];
                System.arraycopy(buffer, 0, frame, 0, n);
                totalSamples += n;

                double sum = 0.0;
                for (int i = 0; i < n; i++) {
                    double v = frame[i];
                    sum += v * v;
                }
                double rms = Math.sqrt(sum / Math.max(1, n)) / 32768.0;
                double db = 20.0 * Math.log10(Math.max(rms, 1e-6));
                double level = clamp((db + 55.0) / 45.0, 0.0, 1.0);

                long now = System.currentTimeMillis();
                double startTh = Math.max(-42.0, noiseFloor + 8.0);
                double contTh = Math.max(-48.0, noiseFloor + 5.0);
                boolean voicedStart = db > startTh;
                boolean voicedCont = db > contTh;
                if (now - lastLevelAt >= LEVEL_INTERVAL_MS) {
                    lastLevelAt = now;
                    postLevel(level, db, inSeg || voicedStart);
                }

                if (!inSeg) {
                    noiseFloor = clamp(noiseFloor * 0.96 + db * 0.04, -70.0, -25.0);
                    preRoll.addLast(frame);
                    while (preRoll.size() > PRE_ROLL_FRAMES) {
                        preRoll.removeFirst();
                    }
                    voicedRun = voicedStart ? voicedRun + 1 : 0;
                    if (voicedRun >= 2) {
                        inSeg = true;
                        voicedRun = 0;
                        seg.clear();
                        seg.addAll(preRoll);
                        preRoll.clear();
                        segSamples = 0;
                        for (short[] part : seg) {
                            segSamples += part.length;
                        }
                        // 当前帧已包含在 seg 内；把它计入语音起点。
                        lastVoiceTotal = totalSamples;
                    }
                } else {
                    seg.add(frame);
                    segSamples += n;
                    if (voicedCont) {
                        lastVoiceTotal = totalSamples;
                    }
                    long segMs = segSamples * 1000L / SAMPLE_RATE;
                    long silenceMs = Math.max(0L, (totalSamples - lastVoiceTotal) * 1000L / SAMPLE_RATE);
                    boolean cut = false;
                    boolean force = false;
                    if (segMs >= MAX_SEGMENT_MS) {
                        cut = true;
                        force = true;
                    } else if (silenceMs >= SILENCE_END_MS && segMs >= MIN_SEGMENT_MS) {
                        cut = true;
                    } else if (silenceMs >= SHORT_IDLE_MS && segMs >= SHORT_IDLE_MS + 200) {
                        cut = true;
                    } else if (silenceMs >= HARD_SHORT_IDLE_MS) {
                        cut = true;
                    }
                    if (cut) {
                        emitSegment(seg, segSamples, force);
                        inSeg = false;
                        seg.clear();
                        preRoll.clear();
                        voicedRun = 0;
                        segSamples = 0;
                    }
                }
            }
        } catch (Exception exc) {
            failed = true;
        } finally {
            // 正常 stop：把还没达到切句条件的尾段也交出去（>=300ms 才送，避免纯静音/咔哒声）。
            try {
                if (inSeg && segSamples * 1000L / SAMPLE_RATE >= 300) {
                    emitSegment(seg, segSamples, true);
                }
            } catch (Exception ignored) { }
            try { rec.stop(); } catch (Exception ignored) { }
            try { rec.release(); } catch (Exception ignored) { }
            synchronized (this) {
                if (record == rec) {
                    record = null;
                }
            }
            if (failed) {
                main.post(() -> {
                    JSObject err = new JSObject();
                    err.put("message", "麦克风采集中断，请检查是否被其他应用占用");
                    notifyListeners("error", err);
                    JSObject st = new JSObject();
                    st.put("recording", false);
                    st.put("reason", "capture_error");
                    notifyListeners("state", st);
                });
            }
        }
    }

    private void emitSegment(List<short[]> frames, int sampleCount, boolean force) {
        if (sampleCount <= 0) {
            return;
        }
        byte[] pcm = new byte[sampleCount * 2];
        int idx = 0;
        for (short[] frame : frames) {
            for (short s : frame) {
                if (idx + 1 >= pcm.length) {
                    break;
                }
                pcm[idx++] = (byte) (s & 0xff);
                pcm[idx++] = (byte) ((s >> 8) & 0xff);
            }
        }
        byte[] wav = wrapWav(pcm);
        String base64 = Base64.encodeToString(wav, Base64.NO_WRAP);
        long durationMs = sampleCount * 1000L / SAMPLE_RATE;
        long startedAt = System.currentTimeMillis() - durationMs;
        int nseq = seq++;
        JSObject data = new JSObject();
        data.put("base64", base64);
        data.put("mime", "audio/wav");
        data.put("durationMs", durationMs);
        data.put("startedAt", startedAt);
        data.put("seq", nseq);
        data.put("sampleRate", SAMPLE_RATE);
        data.put("forced", force);
        main.post(() -> notifyListeners("chunk", data));
    }

    private void postLevel(double level, double db, boolean speaking) {
        JSObject data = new JSObject();
        data.put("level", level);
        data.put("db", db);
        data.put("speaking", speaking);
        main.post(() -> notifyListeners("level", data));
    }

    private static byte[] wrapWav(byte[] pcm) {
        int dataLen = pcm.length;
        ByteBuffer out = ByteBuffer.allocate(44 + dataLen).order(ByteOrder.LITTLE_ENDIAN);
        out.put("RIFF".getBytes(StandardCharsets.US_ASCII));
        out.putInt(36 + dataLen);
        out.put("WAVE".getBytes(StandardCharsets.US_ASCII));
        out.put("fmt ".getBytes(StandardCharsets.US_ASCII));
        out.putInt(16);
        out.putShort((short) 1); // PCM
        out.putShort((short) 1); // mono
        out.putInt(SAMPLE_RATE);
        out.putInt(SAMPLE_RATE * 2); // byte rate
        out.putShort((short) 2); // block align
        out.putShort((short) 16); // bits per sample
        out.put("data".getBytes(StandardCharsets.US_ASCII));
        out.putInt(dataLen);
        out.put(pcm);
        return out.array();
    }

    private static double clamp(double value, double min, double max) {
        return Math.max(min, Math.min(max, value));
    }
}
