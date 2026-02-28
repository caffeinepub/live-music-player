# Live Music Player -- Gerrod Phillin System

## Current State
A basic music player app exists with some panels. Missing the full system as designed by Gerrod Phillin from the notes.

## Requested Changes (Diff)

### Add
- Full app header: "Award Winning Number 1" / Gerrod Phillin -- Engineer / Product Designer / App built: February 27, 2027 / Class: at/Bt/ct/d
- Battery System panel: 800,000W battery with titanium power, animated charging visual (30 Thunders 200,000 Charger), 20-second charge countdown, real-time battery level display, music locked until battery is fully charged, battery in charge of power and file
- Processor panel: 20 Core display, Number 1 Processor in the whole world, at/B/ct/d class, 12 Volt, Big Grant FPGA, CPU Booster Signal Stimulator, Special Generator, 30 Thunders mixed with battery
- 20 Smart Chips panel: grid of 20 chips with status indicators, Clean Sound Control label, each chip labeled with function (monitor/boost/control/effect), anti-lag/anti-clip/anti-stutter/zero noise indicators, Smart Chip Stabilizer 90,000-90,000 range display, 10 storage chips with healing/restoring settings, class at/Bt/ct/d
- Da Bea Stabilizer panel: 800,000-900,000 range, Music Correction label, intelligent amp (corrects not limits), Beat Stabilizer always-running indicator, 80hz bass display, auto frequency control
- Super Power Mode: large button AND toggle switch, activates 120dB mode, connects battery to processor, full stabilizer power on activation
- Volume & Booster: 1000 Watt Loud Booster slider, 100 Watt Volume Control slider (user-operated), real-time dB output display showing what system puts to speaker
- Equalizer / Mixer / DJ Player: window-style equalizer with frequency bands, DJ mixer controls, file picker button (load any audio file from device), music locked until battery charged
- Music visualizer: animated waveform/bars that literally move on screen while music plays
- Bluetooth "Speaker Before You Buy It" panel: 2 Bluetooth speaker graphics placed on screen, shows real-time dB output to speaker, shows system power output, music animation while playing, labeled "Speaker Before You Buy It"
- App Correction Center panel: 9.0 Healing / 9.0 Restoring / 9.0 Freezing / 9.0 Monitoring / 9.0 Scanning -- all displayed with animated status, 700,000 software tools indicator, Never collapses/lags/shuts/freezes display, class at/Bt/ct/d

### Modify
- App color: Blu Ray style -- not too dark, yellow-toned, Triple HD High Quality look, color high resolution 12.0, 80hz standard
- Layout: full scrollable page with all panels top to bottom
- Music playback: file picker opens device browser, actual audio playback through browser Web Audio API, visualizer responds to actual audio

### Remove
- Any placeholder or incomplete panels from previous versions

## Implementation Plan
1. Frontend-only app -- no backend data storage needed beyond player state
2. Use Web Audio API for real audio file playback, analyzer node for visualizer
3. Battery charging animation: 20-second countdown timer before music unlocks, animated fill
4. All panels displayed as distinct sections top to bottom on the page
5. Super Power Mode toggle changes dB display to 120, activates visual effects
6. Sliders for 1000W booster and 100W volume control
7. Equalizer: 8-10 band EQ using Web Audio BiquadFilterNode
8. Bluetooth speaker section with animated speaker graphics and dB meter
9. App Correction Center with animated 9.0 readings cycling
10. Color palette: amber/yellow tones, not too dark, high contrast, electric/blue-ray feel
