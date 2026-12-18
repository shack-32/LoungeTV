package com.loungetv.app

import android.content.pm.PackageManager
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalLifecycleOwner
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import com.loungetv.app.data.AppScreen
import com.loungetv.app.ui.CollectionScreen
import com.loungetv.app.ui.DetailScreen
import com.loungetv.app.ui.HomeScreen
import com.loungetv.app.ui.LoadErrorScreen
import com.loungetv.app.ui.LoadingPane
import com.loungetv.app.ui.LoungeColors
import com.loungetv.app.ui.LoungeTheme
import com.loungetv.app.ui.PairingScreen
import com.loungetv.app.ui.PlayerScreen
import com.loungetv.app.ui.SettingsScreen
import com.loungetv.app.ui.SetupScreen

class MainActivity : ComponentActivity() {
    private val vm: LoungeViewModel by viewModels()

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val tv = packageManager.hasSystemFeature(PackageManager.FEATURE_LEANBACK) ||
            packageManager.hasSystemFeature(PackageManager.FEATURE_TELEVISION)
        setContent {
            val lifecycleOwner = LocalLifecycleOwner.current
            DisposableEffect(lifecycleOwner) {
                val observer = LifecycleEventObserver { _, event ->
                    if (event == Lifecycle.Event.ON_RESUME) vm.onAppForeground()
                }
                lifecycleOwner.lifecycle.addObserver(observer)
                onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
            }
            LoungeTheme {
                AppRoot(vm, tv)
            }
        }
    }
}

@Composable
fun AppRoot(vm: LoungeViewModel, isTv: Boolean) {
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(vm.message) {
        val msg = vm.message
        if (msg != null) {
            snackbar.showSnackbar(msg)
            vm.dismissMessage()
        }
    }
    // Registered before any PlayerScreen BackHandler, so the player's own
    // handler (hide HUD first, then exit) takes precedence when it is present.
    BackHandler(enabled = vm.player != null) { vm.closePlayer() }
    BackHandler(enabled = vm.player == null && vm.settingsOpen) { vm.closeSettings() }
    BackHandler(enabled = vm.player == null && !vm.settingsOpen && vm.auth is AuthState.Ready && vm.screen !is AppScreen.Home) { vm.goHome() }

    Box(modifier = Modifier.fillMaxSize().background(LoungeColors.Ink)) {
        val activePlayer = vm.player
        if (activePlayer != null) {
            PlayerScreen(vm, isTv)
        } else {
            Box(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding()) {
                when (val auth = vm.auth) {
                    AuthState.Boot -> LoadingPane("Starting Lounge TV…")
                    is AuthState.Setup -> SetupScreen(vm, isTv)
                    is AuthState.Pairing -> PairingScreen(vm, isTv)
                    AuthState.LoadingCatalog -> LoadingPane("Loading your shelves…")
                    is AuthState.LoadError -> LoadErrorScreen(vm, isTv)
                    AuthState.Ready -> {
                        if (vm.settingsOpen) SettingsScreen(vm, isTv)
                        else when (vm.screen) {
                            AppScreen.Home -> HomeScreen(vm, isTv)
                            is AppScreen.Collection -> CollectionScreen(vm, isTv)
                            is AppScreen.Detail -> DetailScreen(vm, isTv)
                        }
                    }
                }
            }
        }
        SnackbarHost(
            hostState = snackbar,
            modifier = Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(start = 16.dp, end = 16.dp, bottom = if (activePlayer != null) 96.dp else 24.dp),
        )
    }
}
