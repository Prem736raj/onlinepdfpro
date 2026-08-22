const SUPABASE_URL = "https://upwmevzyochrzskizesh.supabase.co";
const SUPABASE_KEY = "REDACTED";
const supabaseClient = supabase.createClient(SUPABASE_URL, SUPABASE_KEY);

// Check login before buying
async function requireLogin(productId){
  const { data: { user } } = await supabaseClient.auth.getUser();
  if(!user){
    localStorage.setItem("pendingProduct", productId);
    window.location.href = "/login.html";
    return false;
  }
  return true;
}

async function buyProduct(id){ 
  const loggedIn = await requireLogin(id); 
  if(!loggedIn){ 
    return; 
  } 
  // next step: 
  // open Razorpay payment 
}
