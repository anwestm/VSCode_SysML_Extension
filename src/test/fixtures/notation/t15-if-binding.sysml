// spec: Table 15 | If-Then Structured Control Action (body in textual notation), a parameter of its body bound to a pin outside it | p. 96
package Fixture {
    private import ScalarValues::*;
    action def MonitorBattery { out charge : Real; }
    action def AddCharge { in charge : Real; }
    action def EndCharging;
    action def ChargeBattery {
        loop action charging {
            action monitor : MonitorBattery { out charge; }
            then if monitor.charge < 100 {
                action addCharge : AddCharge { in charge = monitor.charge; }
            }
        } until charging.monitor.charge >= 100;
        then action endCharging : EndCharging;
        then done;
    }
    view fig : StandardViewDefinitions::ActionFlowView {
        expose ChargeBattery;
    }
}
