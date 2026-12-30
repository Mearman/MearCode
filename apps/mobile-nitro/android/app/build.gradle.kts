plugins {
  id("com.android.application")
  id("org.jetbrains.kotlin.android")
  id("com.margelo.nitroui")
}

// CI writes the Firebase config for published builds; without it, push stays off.
if (file("google-services.json").exists()) {
  apply(plugin = "com.google.gms.google-services")
}

val mearcode = providers.gradleProperty("nitroMearCode").orNull == "true"

android {
  namespace = "com.t3tools.nitrotrial"
  compileSdk = 36
  ndkVersion = "29.0.14206865"
  defaultConfig {
    applicationId = if (mearcode) "uk.mearman.mearcode" else "com.t3tools.nitrotrial"
    resValue("string", "app_name", if (mearcode) "MearCode" else "T3 Code")
    manifestPlaceholders["nitroScheme"] = if (mearcode) "mearcode-nitro" else "t3nitro"
    manifestPlaceholders["nitroDevScheme"] = if (mearcode) "mearcode-nitro-dev" else "t3nitro-dev"
    manifestPlaceholders["upstreamAppLinks"] = (!mearcode).toString()
    minSdk = 26
    targetSdk = 36
    versionCode = providers.gradleProperty("nitroVersionCode").orNull?.toInt() ?: 1
    versionName = providers.gradleProperty("nitroVersionName").orNull ?: "1.0"
  }
  sourceSets["main"].jniLibs.srcDir("../../../mobile/modules/t3-terminal/android/src/main/jniLibs")
  signingConfigs {
    getByName("debug") {
      storeFile = file("debug.keystore")
      storePassword = "android"
      keyAlias = "androiddebugkey"
      keyPassword = "android"
    }
    // Published builds sign with the release key from CI; local builds keep the debug key.
    System.getenv("NITRO_ANDROID_KEYSTORE_PATH")?.let { path ->
      create("release") {
        storeFile = file(path)
        storePassword = System.getenv("NITRO_ANDROID_KEYSTORE_PASSWORD")
        keyAlias = System.getenv("NITRO_ANDROID_KEY_ALIAS")
        keyPassword = System.getenv("NITRO_ANDROID_KEY_PASSWORD")
      }
    }
  }
  buildTypes {
    getByName("debug") {
      signingConfig = signingConfigs.getByName("debug")
    }
    getByName("release") {
      signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
    }
  }
}

dependencies {
  val runtime = project(":runtime")
  implementation(runtime)
}
