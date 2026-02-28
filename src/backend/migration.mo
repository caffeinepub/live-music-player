import Array "mo:core/Array";

module {
  type EqSettings = {
    bass : Int;
    mid : Int;
    treble : Int;
    highRes : Int;
  };

  type OldActor = {
    var superPowerMode : Bool;
    var volume : Nat;
    var boosterLevel : Nat;
    var stabilizerEnabled : Bool;
    var soundMagnetEnabled : Bool;
    var eqSettings : EqSettings;
    var batteryLevel : Nat;
    var smartChipsEnabled : Bool;
    var currentTrackName : Text;
  };

  type NewActor = {
    var currentSettings : {
      volume : Nat;
      boosterLevel : Nat;
      superPowerMode : Bool;
      eqBands : [Int];
    };
  };

  let numEqBands = 10;

  public func run(old : OldActor) : NewActor {
    let eqBands = Array.tabulate(numEqBands, func(i) {
      switch (i) {
        case (0) { old.eqSettings.bass };
        case (5) { old.eqSettings.mid };
        case (9) { old.eqSettings.treble };
        case (_) { 0 };
      };
    });

    { var currentSettings = {
      volume = old.volume;
      boosterLevel = old.boosterLevel;
      superPowerMode = old.superPowerMode;
      eqBands;
    } };
  };
};
