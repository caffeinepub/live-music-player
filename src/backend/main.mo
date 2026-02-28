import Array "mo:core/Array";
import Runtime "mo:core/Runtime";
import Migration "migration";

(with migration = Migration.run)
actor {
  // Constants
  let numEqBands = 10;
  let maxVolume = 100;
  let maxBoosterLevel = 100;

  // Settings Data Structure
  type Settings = {
    volume : Nat;
    boosterLevel : Nat;
    superPowerMode : Bool;
    eqBands : [Int];
  };

  var currentSettings : Settings = {
    volume = 50;
    boosterLevel = 50;
    superPowerMode = false;
    eqBands = Array.tabulate(numEqBands, func(_) { 0 });
  };

  // Validate volume and booster level
  func validateRange(value : Nat, maxValue : Nat) {
    if (value > maxValue) {
      Runtime.trap("Value must be between 0 and " # maxValue.toText());
    };
  };

  func validateEqBands(bands : [Int]) : [Int] {
    if (bands.size() != numEqBands) {
      Runtime.trap("EqBands array must have exactly " # numEqBands.toText() # " bands.");
    };
    bands;
  };

  // Setter for all settings
  public shared ({ caller }) func setSettings(newSettings : Settings) : async () {
    validateRange(newSettings.volume, maxVolume);
    validateRange(newSettings.boosterLevel, maxBoosterLevel);
    let validatedBands = validateEqBands(newSettings.eqBands);

    currentSettings := {
      newSettings with eqBands = validatedBands
    };
  };

  // Individual setters
  public shared ({ caller }) func setVolume(volume : Nat) : async () {
    validateRange(volume, maxVolume);
    currentSettings := { currentSettings with volume };
  };

  public shared ({ caller }) func setBoosterLevel(level : Nat) : async () {
    validateRange(level, maxBoosterLevel);
    currentSettings := { currentSettings with boosterLevel = level };
  };

  public shared ({ caller }) func setSuperPowerMode(enabled : Bool) : async () {
    currentSettings := { currentSettings with superPowerMode = enabled };
  };

  public shared ({ caller }) func setEqBands(bands : [Int]) : async () {
    let validatedBands = validateEqBands(bands);
    currentSettings := { currentSettings with eqBands = validatedBands };
  };

  public shared ({ caller }) func setEqBand(bandIndex : Nat, value : Int) : async () {
    if (bandIndex >= numEqBands) {
      Runtime.trap("Band index must be between 0 and " # (numEqBands - 1).toText());
    };

    let updatedBands = Array.tabulate(
      numEqBands,
      func(i) {
        if (i == bandIndex) { value } else { currentSettings.eqBands[i] };
      },
    );

    currentSettings := {
      currentSettings with eqBands = updatedBands
    };
  };

  // Getters
  public query ({ caller }) func getSettings() : async Settings {
    currentSettings;
  };

  public query ({ caller }) func getVolume() : async Nat {
    currentSettings.volume;
  };

  public query ({ caller }) func getBoosterLevel() : async Nat {
    currentSettings.boosterLevel;
  };

  public query ({ caller }) func getSuperPowerMode() : async Bool {
    currentSettings.superPowerMode;
  };

  public query ({ caller }) func getEqBands() : async [Int] {
    currentSettings.eqBands;
  };

  // Reset to defaults
  public shared ({ caller }) func resetToDefault() : async () {
    currentSettings := {
      volume = 50;
      boosterLevel = 50;
      superPowerMode = false;
      eqBands = Array.tabulate(numEqBands, func(_) { 0 });
    };
  };
};
