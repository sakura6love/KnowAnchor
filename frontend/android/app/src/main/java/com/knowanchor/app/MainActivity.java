package com.knowanchor.app;

import android.Manifest;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import androidx.activity.EdgeToEdge;
import com.getcapacitor.BridgeActivity;

import java.util.ArrayList;
import java.util.List;

public class MainActivity extends BridgeActivity {

    private static final int REQUEST_RUNTIME = 4001;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        // 必须在 BridgeActivity 创建桥之前注册，WebView 才能发现 LiveAudio 连续录音插件。
        registerPlugin(LiveAudioPlugin.class);
        super.onCreate(savedInstanceState);
        EdgeToEdge.enable(this);
        requestRuntimePermissions();
    }

    // 真机录音/拍照/局域网访问必须在原生侧运行时申请，避免 WebView 静默失败。
    private void requestRuntimePermissions() {
        if (Build.VERSION.SDK_INT < 23) {
            return;
        }
        List<String> need = new ArrayList<>();
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.RECORD_AUDIO);
        }
        if (checkSelfPermission(Manifest.permission.CAMERA) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.CAMERA);
        }
        if (Build.VERSION.SDK_INT >= 37
                && checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) != PackageManager.PERMISSION_GRANTED) {
            need.add(Manifest.permission.ACCESS_LOCAL_NETWORK);
        }
        if (!need.isEmpty()) {
            requestPermissions(need.toArray(new String[0]), REQUEST_RUNTIME);
        }
    }
}
