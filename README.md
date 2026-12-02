# Lock-in SPCM Trainer

An interactive simulator for learning how to use a **lock-in amplifier** in a **scanning photocurrent microscopy (SPCM)** experiment. You can change every important setting: lock-in parameters, sample resistance, signal strength, modulation frequency, the pre-amplifier and more. The simulator shows what the instrument would show, and a built-in tutor explains what each change means and what it did to your measurement.

No installation, no build step, no internet connection needed: **open `index.html` in a browser.**

## What is simulated

```
laser ─ chopper (f_mod) ─▶ sample I(x,y), R_s, C, τ_det ─▶ pre-amp (G, BW) or 10 MΩ input
      ─▶ mixer × reference (n·f_mod, θ) ─▶ RC low-pass (τ, 6–24 dB/oct) ─▶ X, Y ─▶ 16-bit DAQ ─▶ map
```

- **Sample:** a 2D-semiconductor flake between source and drain electrodes. Photocurrent comes from the two Schottky contacts (with opposite signs), a grain boundary and a defect. The map is convolved with the laser spot.
- **Modulation:** a chopped square wave (fundamental = √2/π·I_pk, odd harmonics only) or sine modulation. The chopper's phase delay is unknown to you, as in a real setup.
- **Front end:** a transimpedance pre-amp with gain–bandwidth trade-off, input impedance, 10 V saturation and inversion (180°). Or the lock-in's 10 MΩ ∥ 25 pF voltage input, which forms an RC low-pass with the sample.
- **Noise:** Johnson noise of the sample, 1/f excess noise, laser intensity noise (which scales with the signal), pre-amp e_n and i_n (including the e_n·C noise gain), feedback-resistor noise and lock-in input noise. Mains pickup is included at 50 or 60 Hz and its harmonics.
- **Lock-in:** sensitivity (with input and output overload), dynamic reserve, time constant, slope, reference phase with auto-phase, and 1f/2f/3f detection. The low-pass filter is integrated in time. Off-reference terms (the 2f product, mains beats) use the exact filter response.
- **Scanning:** step-and-dwell raster with fly-back. The X/Y outputs are digitised by a 16-bit DAQ on ±10 V, so too-short dwell times smear the map and coarse ranges show quantisation.

## The GUI

| Area | What it shows |
| --- | --- |
| Signal-chain bar | Every block with its key numbers, coloured green/amber/red by the health check. Click a block to jump to its settings. |
| Left column | All settings. Each one has an ⓘ explanation and a live hint (for example ENBW and settling time under τ). |
| Front panel | X, Y, R, θ readouts with bar meters, overload LEDs, phase buttons with AUTO PHASE, and a strip chart compared with the ideal value. |
| Oscilloscope | The lock-in input waveform, triggered on the reference, with the lock-in's reference sine overlaid. |
| Spectrum | Noise floor in the lock-in's ENBW, signal harmonics, mains lines and front-end poles. Below it, a zoom around f_ref shows the filter shape and how much of each interfering tone gets through. |
| Microscope | Click the sample to park the laser, scan a map (X, Y, R, θ) and compare a line profile of the measurement with the ideal. |
| Tutor | A guided lesson card, “What just happened” for each change, a measurement health check, key numbers and a noise budget. |

### Lessons

1. First light: find the signal and set the phase
2. Time constant: noise versus speed
3. Stay away from the mains
4. The 1 GΩ sample (voltage input vs. current pre-amp)
5. Pre-amp gain versus bandwidth
6. Scanning without smearing
7. X, not R (signed maps, the Rayleigh noise floor)
8. Sensitivity and dynamic reserve
9. A slow photoresponse (choosing f_mod)
10. What does the lock-in actually measure? (Fourier components, harmonics)

The app checks each lesson's goals live. Completed lessons are remembered in the browser.

## Files

```
index.html        page layout and primer
css/style.css     styles (light/dark)
js/physics.js     signal-chain model: front end, noise, tones, demodulation, sample, analysis
js/engine.js      time-domain lock-in simulation and scanning
js/plots.js       canvas plotting helpers and colour maps
js/tutor.js       explanations, health checks, lessons
js/app.js         GUI wiring and render loop
tests/run.js      self-checks of the model (node tests/run.js)
```

## Tests

```
node tests/run.js
```

The tests check the ENBW of every filter slope, the 99 % settling times (4.6/6.6/8.4/10 τ) and the Fourier coefficients. They also check that the simulated output noise and mean agree statistically with the analytic prediction e_n·√ENBW.

## Model notes

Instrument figures are typical values, not those of a specific product: input noise, gain–bandwidth product (10¹² Hz·Ω), input impedances, output swing and the reserve factors. They are chosen so that the trade-offs behave as they do in a real lab.
