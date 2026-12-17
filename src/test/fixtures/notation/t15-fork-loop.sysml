// spec: Table 15 | Actions with Control Nodes | p. 92
package Fixture {
    action context {
        attribute again : ScalarValues::Boolean;
        first start;
        then merge loop;
        merge loop;
        then fork fork1;
            then a1;
            then a2;
        action a1;
        then join1;
        action a2;
        then join1;
        join join1;
        then decide check;
            if again then loop;
            else done;
    }
    view fig : StandardViewDefinitions::ActionFlowView {
        expose context;
    }
}
