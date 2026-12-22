plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

// The web app at the repository root is bundled into the APK and served from inside the app,
// so nothing needs hosting (no GitHub Pages or Vercel).
val webFiles = listOf(
    "index.html", "app.js", "extras.js", "airlines.json", "route_airports.json", "aircraft_facts.json", "airports.json", "navaids.json", "aircraft_types.json",
    "manifest.webmanifest", "icon.svg", "icon-180.png", "icon-192.png", "icon-512.png",
)
val webAssetsDir = layout.buildDirectory.dir("generated/webAssets")
val copyWebApp by tasks.registering(Copy::class) {
    from(rootProject.projectDir.parentFile) { include(webFiles) }
    into(webAssetsDir.map { it.dir("web") })
}

android {
    namespace = "com.example.overhead"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.example.overhead"   // change to your own reverse-domain id if you like
        minSdk = 26
        targetSdk = 35
        // CI passes its run number so each new APK installs over the last one.
        versionCode = (System.getenv("GITHUB_RUN_NUMBER") ?: "1").toInt()
        versionName = "1.0.${System.getenv("GITHUB_RUN_NUMBER") ?: "0"}"
    }

    signingConfigs {
        // A fixed key kept in the repo so every build (CI or local) can update the installed app.
        // It only protects a sideloaded personal app; use your own key before publishing anywhere.
        create("sideload") {
            storeFile = file("sideload.keystore")
            storePassword = "overhead"
            keyAlias = "overhead"
            keyPassword = "overhead"
        }
    }

    buildTypes {
        getByName("debug") { signingConfig = signingConfigs.getByName("sideload") }
        getByName("release") {
            isMinifyEnabled = false
            signingConfig = signingConfigs.getByName("sideload")
        }
    }

    sourceSets["main"].assets.srcDir(webAssetsDir)

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

tasks.named("preBuild") { dependsOn(copyWebApp) }
