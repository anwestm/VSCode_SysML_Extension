// spec: Table 15 | Actions with Control Nodes | p. 92
package Fixture {
    action context {
        first start;
        then fork fork1;
            then a1;
            then a2;
            then join1;
        action a1;
        then a3;
        action a3;
        then join1;
        action a2;
        then join1;
        join join1;
        then fork fork2;
            then b1;
            then b2;
            then b3;
            then b4;
        action b1; then join2;
        action b2; then join2;
        action b3; then join2;
        action b4; then join2;
        join join2;
        then done;
    }
    view fig : StandardViewDefinitions::ActionFlowView {
        expose context;
    }
}
