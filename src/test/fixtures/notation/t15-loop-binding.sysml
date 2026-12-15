// spec: Table 15 | Action with Until Loop (body in graphical notation), a parameter bound to a pin outside the loop | p. 94
package Fixture {
    private import ScalarValues::*;
    action def MonitorBattery { out charge : Real; }
    action def AddCharge { in charge : Real; }
    action def ChargeBattery {
        action monitor : MonitorBattery { out charge; }
        then loop action charging {
            action addCharge : AddCharge { in charge = monitor.charge; }
        } until monitor.charge >= 100;
        then done;
    }
    view fig : StandardViewDefinitions::ActionFlowView {
        expose ChargeBattery;
    }
}
